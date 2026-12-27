// plan: K8b adversarial tests for engram-client-adapter (packages/adapters/client-adapter).
// Contract sources (three-way): README.md, docs/plans/2026-12-23-k8b-client-adapter.md, engram-contracts
// CLIENT_ADAPTER_CONTRACT / CLIENT_ADAPTER_METHODS / K8_CONTRACTS. Read-only against src.
// Stack: recording uiShell + commandApi stubs (per-method call logs, sentinel results, sentinel errors,
// promise identity, Proxy key traces) plus the real workspace packages by name, and a real UiShell
// wired to a stub View API and stub switches (no real DSH slots/locale/theme exist in this slice by design).
//
// [DEFECT] confirmed on 97088e7 (working tree before the owner fix): the constructor did not validate
// uiShell.bootstrap, so a uiShell without bootstrap constructed successfully and only failed later at
// renderLocalPage() with UiShellError UI_INVALID from ui-shell. Minimal repro:
//   new ClientAdapter({ uiShell: { listContributions: () => [], getView() {} }, commandApi: { execute() {} } })
//   // constructed OK on 97088e7; renderLocalPage() then threw UiShellError UI_INVALID
// The current working tree requires bootstrap (SHA256 802C4DE680A9B9722577B528B1BD5426D3033964563A7800A7270D0F631B4579);
// the [REGRESSION] test below pins the fix. Observations only (outside the documented contract) are listed at the bottom.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as contracts from 'engram-contracts';
import * as byName from 'engram-client-adapter';
import { UiShell, UiShellError, UI_WORKBENCHES, renderLocalPage as renderUiLocalPage } from 'engram-ui-shell';
import { ClientAdapter, ClientAdapterError, clientAdapterPlugin, CLIENT_ADAPTER_SERVICE } from '../src/index.js';
import * as byPath from '../src/index.js';

const EXPECTED_METHODS = Object.freeze(['listContributions', 'getView', 'executeCommand', 'renderLocalPage']);
const EXPECTED_EXPORTS = Object.freeze(['CLIENT_ADAPTER_SERVICE', 'ClientAdapter', 'ClientAdapterError', 'clientAdapterPlugin']);
const own = (object, key) => Object.hasOwn(object, key);

function makeUi(handlers = {}) {
  const calls = [];
  const ui = {
    calls,
    contributions: UI_WORKBENCHES.map((entry) => ({ ...entry, enabled: true })),
    bootstrap(...args) {
      calls.push({ method: 'bootstrap', args, receiver: this });
      if (handlers.bootstrap) return handlers.bootstrap.apply(this, args);
      return { enabled: true, version: 1, contributions: this.contributions, switchManifest: [{ id: 'ui.shell', enabled: true }, { id: 'ui.star-map', enabled: true }] };
    },
    listContributions(...args) {
      calls.push({ method: 'listContributions', args, receiver: this });
      if (handlers.listContributions) return handlers.listContributions.apply(this, args);
      return this.contributions;
    },
    getView(...args) {
      calls.push({ method: 'getView', args, receiver: this });
      if (handlers.getView) return handlers.getView.apply(this, args);
      return Object.freeze({ enabled: true, view: args[0], data: { name: args[0], options: args[1] } });
    },
    registerContribution(...args) { calls.push({ method: 'registerContribution', args, receiver: this }); throw new Error('registerContribution must not be called'); },
  };
  return ui;
}
function makeCommand(handlers = {}) {
  const calls = [];
  const commandApi = {
    calls,
    execute(...args) {
      calls.push({ method: 'execute', args, receiver: this });
      if (handlers.execute) return handlers.execute.apply(this, args);
      return { ok: true, action: args[0], input: args[1] };
    },
    listActions(...args) { calls.push({ method: 'listActions', args, receiver: this }); throw new Error('listActions must not be called'); },
  };
  return commandApi;
}
function makeAdapter(uiHandlers = {}, commandHandlers = {}) {
  const ui = makeUi(uiHandlers); const commandApi = makeCommand(commandHandlers);
  const adapter = new ClientAdapter({ uiShell: ui, commandApi });
  return { adapter, ui, commandApi };
}
const isClientInvalid = (label) => (error) => {
  assert.ok(error instanceof ClientAdapterError, label + ' must raise ClientAdapterError');
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'ClientAdapterError');
  assert.equal(error.code, 'CLIENT_INVALID');
  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.length > 0);
  assert.equal(own(error, 'details'), false);
  return true;
};
const evilShell = (log) => ({
  bootstrap() { log.push('bootstrap'); throw new Error('evil shell bootstrap used'); },
  getView() { log.push('getView'); throw new Error('evil shell getView used'); },
  listContributions() { log.push('listContributions'); throw new Error('evil shell listContributions used'); },
  registerContribution() { log.push('registerContribution'); throw new Error('evil shell registerContribution used'); },
});

test('public surface matches engram.client.adapter: exact exports, frozen 4-method contract as the second K8 item, prototype and error shape', async () => {
  assert.deepEqual(Object.keys(byName).sort(), [...EXPECTED_EXPORTS].sort());
  assert.equal('default' in byName, false);
  assert.deepEqual(Object.keys(byPath).sort(), Object.keys(byName).sort());
  for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], 'root and by-path export identity: ' + key);
  for (const deep of ['src/index.js', 'src/client-adapter.js', 'src/plugin.js', 'package.json', 'README.md', 'test/client-adapter.test.js', 'test/client-adapter-adversarial.test.js', 'test/k8b-package-boundary.test.js']) {
    await assert.rejects(() => import('engram-client-adapter/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import must be blocked: ' + deep);
  }
  assert.equal(Object.hasOwn(contracts, 'CLIENT_ADAPTER_CONTRACT'), true);
  assert.equal(Object.hasOwn(contracts, 'CLIENT_ADAPTER_METHODS'), true);
  assert.deepEqual(contracts.CLIENT_ADAPTER_CONTRACT, { id: 'engram.client.adapter', version: '1.0.0' });
  assert.equal(Object.isFrozen(contracts.CLIENT_ADAPTER_CONTRACT), true);
  assert.equal(Object.isFrozen(contracts.CLIENT_ADAPTER_METHODS), true);
  assert.deepEqual([...contracts.CLIENT_ADAPTER_METHODS], [...EXPECTED_METHODS]);
  assert.equal(contracts.CLIENT_ADAPTER_METHODS.length, 4);
  assert.throws(() => { contracts.CLIENT_ADAPTER_METHODS.push('extra'); }, TypeError);
  assert.equal(contracts.K8_CONTRACTS.length, 2);
  assert.equal(contracts.K8_CONTRACTS[0], contracts.SERVER_ADAPTER_CONTRACT);
  assert.equal(contracts.K8_CONTRACTS[1], contracts.CLIENT_ADAPTER_CONTRACT, 'the current second K8 item is the client adapter contract');
  assert.deepEqual(contracts.K8_CONTRACTS, [contracts.SERVER_ADAPTER_CONTRACT, contracts.CLIENT_ADAPTER_CONTRACT]);
  assert.equal(Object.isFrozen(contracts.K8_CONTRACTS), true);
  assert.throws(() => { contracts.K8_CONTRACTS.push(contracts.CLIENT_ADAPTER_CONTRACT); }, TypeError);
  for (const group of ['K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS', 'K5_CONTRACTS', 'K6_CONTRACTS', 'K7_CONTRACTS']) {
    assert.equal(contracts[group].includes(contracts.CLIENT_ADAPTER_CONTRACT), false, group + ' must not include the K8 client adapter contract');
    assert.equal(contracts[group].includes(contracts.SERVER_ADAPTER_CONTRACT), false, group + ' must not include the K8 server adapter contract');
  }
  const contractsByPath = await import('../../../contracts/src/index.js');
  assert.equal(contractsByPath.CLIENT_ADAPTER_CONTRACT, contracts.CLIENT_ADAPTER_CONTRACT);
  assert.equal(contractsByPath.CLIENT_ADAPTER_METHODS, contracts.CLIENT_ADAPTER_METHODS);
  assert.equal(contractsByPath.K8_CONTRACTS, contracts.K8_CONTRACTS);

  assert.deepEqual(Object.getOwnPropertyNames(ClientAdapter.prototype).sort(), ['constructor', ...EXPECTED_METHODS].sort(), 'prototype has exactly the 4 contract methods plus constructor');
  assert.deepEqual(Object.getOwnPropertySymbols(ClientAdapter.prototype), []);
  for (const method of EXPECTED_METHODS) assert.equal(typeof ClientAdapter.prototype[method], 'function', 'ClientAdapter.' + method);
  const { adapter } = makeAdapter();
  assert.equal(Object.getPrototypeOf(adapter), ClientAdapter.prototype);
  assert.deepEqual(Object.getOwnPropertyNames(adapter), [], 'no public instance state leaks out');
  assert.equal(typeof ClientAdapter, 'function');
  assert.equal(CLIENT_ADAPTER_SERVICE, 'clientAdapter');

  assert.equal(Object.getPrototypeOf(ClientAdapterError), Error);
  const detailed = new ClientAdapterError('CLIENT_INVALID', 'bad input', { field: 'x' });
  assert.ok(detailed instanceof Error && detailed instanceof ClientAdapterError);
  assert.equal(detailed.name, 'ClientAdapterError');
  assert.equal(detailed.code, 'CLIENT_INVALID');
  assert.equal(detailed.message, 'bad input');
  assert.deepEqual(detailed.details, { field: 'x' });
  const bare = new ClientAdapterError('CLIENT_INVALID');
  assert.equal(bare.message, 'CLIENT_INVALID');
  assert.equal(own(bare, 'details'), false);
  assert.equal(own(new ClientAdapterError('CLIENT_INVALID', 'msg', undefined), 'details'), false);
});

test('constructor validates all three uiShell collaborators (listContributions, getView, bootstrap) and commandApi.execute with CLIENT_INVALID, without touching them', () => {
  const rejectedValues = [undefined, null, 'x', 1, true, {}, []];
  for (const method of ['listContributions', 'getView', 'bootstrap']) {
    for (const replacement of rejectedValues) {
      const ui = makeUi();
      if (replacement === undefined) delete ui[method]; else ui[method] = replacement;
      assert.throws(() => new ClientAdapter({ uiShell: ui, commandApi: makeCommand() }), isClientInvalid('uiShell.' + method + ' = ' + String(replacement)));
    }
  }
  for (const replacement of rejectedValues) {
    const commandApi = makeCommand();
    if (replacement === undefined) delete commandApi.execute; else commandApi.execute = replacement;
    assert.throws(() => new ClientAdapter({ uiShell: makeUi(), commandApi }), isClientInvalid('commandApi.execute = ' + String(replacement)));
  }
  for (const options of [{}, { uiShell: makeUi() }, { commandApi: makeCommand() }, { uiShell: null, commandApi: makeCommand() }, { uiShell: makeUi(), commandApi: null }]) {
    assert.throws(() => new ClientAdapter(options), isClientInvalid('missing collaborator in ' + JSON.stringify(Object.keys(options))));
  }
  // valid collaborators may be class instances, prototype-inherited methods, or null-prototype objects
  class Ui { listContributions() { return []; } getView() { return null; } bootstrap() { return { enabled: true, version: 1, contributions: [], switchManifest: [] }; } }
  class Cmd { execute() { return null; } }
  assert.ok(new ClientAdapter({ uiShell: new Ui(), commandApi: new Cmd() }) instanceof ClientAdapter);
  const inheritedUi = Object.create({ listContributions() { return []; }, getView() { return null; }, bootstrap() { return { enabled: true, version: 1, contributions: [], switchManifest: [] }; } });
  const inheritedCmd = Object.create({ execute() { return null; } });
  assert.ok(new ClientAdapter({ uiShell: inheritedUi, commandApi: inheritedCmd }) instanceof ClientAdapter);
  const nullUi = Object.assign(Object.create(null), { listContributions() { return []; }, getView() { return null; }, bootstrap() { return { enabled: true, version: 1, contributions: [], switchManifest: [] }; } });
  const nullCmd = Object.assign(Object.create(null), { execute() { return null; } });
  assert.ok(new ClientAdapter({ uiShell: nullUi, commandApi: nullCmd }) instanceof ClientAdapter);
  // construction must not call any collaborator method
  const ui = makeUi(); const commandApi = makeCommand();
  new ClientAdapter({ uiShell: ui, commandApi });
  assert.equal(ui.calls.length + commandApi.calls.length, 0, 'construction must not invoke collaborators');
});

test('[REGRESSION] missing uiShell.bootstrap is rejected at construction with CLIENT_INVALID (was [DEFECT] on 97088e7)', () => {
  const uiShell = { listContributions() { return []; }, getView() { return null; } };
  assert.throws(() => new ClientAdapter({ uiShell, commandApi: { execute() {} } }), isClientInvalid('uiShell without bootstrap'));
  let provided = 0;
  assert.throws(() => clientAdapterPlugin.apply({ uiShell: { listContributions: () => [], getView() {} }, commandApi: { execute() {} }, provide() { provided += 1; } }), isClientInvalid('plugin apply with uiShell without bootstrap'));
  assert.equal(provided, 0, 'a failed mount must not provide a half-built service');
  // the other two methods alone are not a uiShell either: each one is independently required
  assert.throws(() => new ClientAdapter({ uiShell: { getView() {}, bootstrap() {} }, commandApi: { execute() {} } }), isClientInvalid('uiShell without listContributions'));
  assert.throws(() => new ClientAdapter({ uiShell: { listContributions() { return []; }, bootstrap() {} }, commandApi: { execute() {} } }), isClientInvalid('uiShell without getView'));
});

test('listContributions returns fresh shallow copies of the uiShell catalogue: seven workbench descriptors, no cache, receiver and errors untouched', () => {
  const ui = makeUi();
  const adapter = new ClientAdapter({ uiShell: ui, commandApi: makeCommand() });
  const source = ui.contributions;
  const first = adapter.listContributions();
  assert.deepEqual(first, source);
  assert.deepEqual(first.map((c) => c.id), ['home', 'star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
  assert.deepEqual(first.map((c) => c.id), UI_WORKBENCHES.map((w) => w.id));
  assert.equal(first.length, 7);
  for (const entry of first) assert.equal(typeof entry.enabled, 'boolean');
  assert.notEqual(first, source, 'the array itself is a copy');
  for (let i = 0; i < first.length; i += 1) assert.notEqual(first[i], source[i], 'each descriptor is copied: ' + first[i].id);
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].method, 'listContributions');
  assert.equal(ui.calls[0].receiver, ui);
  assert.deepEqual(ui.calls[0].args, []);

  // shallow copies: nested values stay shared, top-level mutation never leaks into the uiShell catalogue
  const nested = { id: 'inbox', title: 'Inbox', view: 'inbox', switchId: 'ui.inbox', enabled: true, meta: { marker: true } };
  ui.contributions = [nested];
  const copied = adapter.listContributions();
  assert.notEqual(copied[0], nested);
  assert.equal(copied[0].meta, nested.meta, 'README promises shallow copies');
  copied[0].enabled = false; copied[0].title = 'mutated'; copied[0].extra = 'injected'; copied.push({ id: 'evil' });
  assert.equal(nested.enabled, true); assert.equal(nested.title, 'Inbox'); assert.equal(own(nested, 'extra'), false); assert.equal(ui.contributions.length, 1);
  assert.deepEqual(adapter.listContributions(), [{ id: 'inbox', title: 'Inbox', view: 'inbox', switchId: 'ui.inbox', enabled: true, meta: { marker: true } }]);

  // no cache: a live state change in the catalogue is reflected, and every call delegates again
  ui.contributions = UI_WORKBENCHES.map((entry) => ({ ...entry, enabled: false }));
  const afterStateChange = adapter.listContributions();
  assert.equal(afterStateChange.length, 7);
  assert.equal(afterStateChange.every((entry) => entry.enabled === false), true, 'disabled flags are read live, not cached');
  const callCount = ui.calls.length;
  adapter.listContributions(); adapter.listContributions();
  assert.equal(ui.calls.length, callCount + 2, 'one delegate call per listContributions()');
  assert.equal(ui.calls.every((call) => call.method === 'listContributions' && call.receiver === ui), true);

  // frozen source descriptors still come back as mutable copies
  const frozen = Object.freeze([Object.freeze({ id: 'star-map', title: 'Star map', view: 'starMap', switchId: 'ui.star-map', enabled: true })]);
  ui.contributions = frozen;
  const thawed = adapter.listContributions();
  assert.deepEqual(thawed, frozen);
  assert.equal(Object.isFrozen(thawed), false);
  assert.equal(Object.isFrozen(thawed[0]), false);
  thawed[0].enabled = false; thawed.push({ id: 'x' });
  assert.equal(frozen[0].enabled, true); assert.equal(frozen.length, 1);

  // prototype-named contribution ids are plain data and do not disturb copying
  ui.contributions = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'].map((id) => ({ id, title: id, view: 'inbox', switchId: 'ui.inbox', enabled: true }));
  const weird = adapter.listContributions();
  assert.deepEqual(weird.map((c) => c.id), ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']);
  assert.equal(own(weird[1], 'id'), true); assert.equal(weird[1].id, '__proto__');
  assert.equal(Object.getPrototypeOf(weird[1]), Object.prototype);
  assert.equal(({}).polluted, undefined);

  // the underlying error escapes unchanged
  const boom = new Error('listContributions-boom');
  const failing = makeUi({ listContributions() { throw boom; } });
  const failingAdapter = new ClientAdapter({ uiShell: failing, commandApi: makeCommand() });
  assert.throws(() => failingAdapter.listContributions(), (error) => error === boom, 'listContributions errors must not be wrapped');
  assert.equal(failing.calls.length, 1);
});

test('getView delegates with identical arguments, receiver, result and error references; disabled structures pass through without new gating', async () => {
  const options = { limit: 2, nested: { a: 1 } };
  const result = Object.freeze({ enabled: true, view: 'inbox', data: { sentinel: true } });
  const { adapter, ui, commandApi } = makeAdapter({ getView: () => result });
  const out = adapter.getView('inbox', options);
  assert.equal(out, result, 'the uiShell result reference is returned unchanged');
  assert.equal(ui.calls.length, 1);
  assert.equal(commandApi.calls.length, 0);
  const call = ui.calls[0];
  assert.equal(call.method, 'getView');
  assert.equal(call.receiver, ui);
  assert.equal(call.args.length, 2);
  assert.equal(call.args[0], 'inbox');
  assert.equal(call.args[1], options, 'options reference is forwarded unchanged');

  // defaulted options are a fresh {} per call (the documented default), explicit undefined behaves the same
  const uiDefault = makeUi(); const adapterDefault = new ClientAdapter({ uiShell: uiDefault, commandApi: makeCommand() });
  adapterDefault.getView('inbox'); adapterDefault.getView('inbox'); adapterDefault.getView('inbox', undefined);
  assert.equal(uiDefault.calls.length, 3);
  for (const record of uiDefault.calls) {
    assert.equal(record.method, 'getView');
    assert.equal(record.args.length, 2);
    assert.equal(record.args[0], 'inbox');
    assert.deepEqual(record.args[1], {});
  }
  assert.notEqual(uiDefault.calls[0].args[1], uiDefault.calls[1].args[1], 'a fresh default object per call');
  assert.notEqual(uiDefault.calls[0].args[1], uiDefault.calls[2].args[1]);

  // validation is uiShell's job: odd option values are forwarded untouched
  const uiPass = makeUi(); const adapterPass = new ClientAdapter({ uiShell: uiPass, commandApi: makeCommand() });
  for (const odd of [null, 0, '', false, [], 'x']) {
    adapterPass.getView('inbox', odd);
    assert.equal(uiPass.calls.at(-1).args[1], odd, 'odd options forwarded by reference: ' + String(odd));
  }

  // disabled state passes through as the same frozen object: the adapter adds no gate of its own
  const disabled = Object.freeze({ enabled: false, view: 'inbox', data: null, reason: 'disabled by feature switch' });
  const uiDisabled = makeUi({ getView: () => disabled });
  const adapterDisabled = new ClientAdapter({ uiShell: uiDisabled, commandApi: makeCommand() });
  const disabledOut = adapterDisabled.getView('inbox', options);
  assert.equal(disabledOut, disabled);
  assert.deepEqual(disabledOut, { enabled: false, view: 'inbox', data: null, reason: 'disabled by feature switch' });
  assert.equal(Object.isFrozen(disabledOut), true);
  assert.deepEqual(uiDisabled.calls.map((record) => record.method), ['getView'], 'a disabled lookup is not re-gated or supplemented');

  // UI_* errors and arbitrary errors escape with their original identity
  const unknown = Object.assign(new UiShellError('UI_UNKNOWN_VIEW', 'unknown view: nope'), { marker: 'unknown' });
  const uiUnknown = makeUi({ getView() { throw unknown; } });
  const adapterUnknown = new ClientAdapter({ uiShell: uiUnknown, commandApi: makeCommand() });
  assert.throws(() => adapterUnknown.getView('nope'), (error) => error === unknown && error instanceof UiShellError && error.code === 'UI_UNKNOWN_VIEW');
  const invalid = new UiShellError('UI_INVALID', 'view options must be an object');
  const uiInvalid = makeUi({ getView() { throw invalid; } });
  const adapterInvalid = new ClientAdapter({ uiShell: uiInvalid, commandApi: makeCommand() });
  assert.throws(() => adapterInvalid.getView('inbox', 7), (error) => error === invalid && error.code === 'UI_INVALID');
  const raw = new Error('uiShell-raw-boom');
  const uiRaw = makeUi({ getView() { throw raw; } });
  const adapterRaw = new ClientAdapter({ uiShell: uiRaw, commandApi: makeCommand() });
  assert.throws(() => adapterRaw.getView('inbox'), (error) => error === raw);
  assert.equal(uiRaw.calls.length, 1);

  // async values keep their promise identity and rejection reason
  const deferred = Promise.resolve({ async: true });
  const uiAsync = makeUi({ getView: () => deferred });
  const adapterAsync = new ClientAdapter({ uiShell: uiAsync, commandApi: makeCommand() });
  const pending = adapterAsync.getView('inbox');
  assert.equal(pending, deferred, 'the same promise is handed back');
  assert.deepEqual(await pending, { async: true });
  const asyncBoom = new Error('async-view-boom');
  const rejecting = Promise.reject(asyncBoom);
  const uiReject = makeUi({ getView: () => rejecting });
  const adapterReject = new ClientAdapter({ uiShell: uiReject, commandApi: makeCommand() });
  const rejected = adapterReject.getView('inbox');
  assert.equal(rejected, rejecting);
  await assert.rejects(rejected, (error) => error === asyncBoom);

  // prototype-named view names are data, not local lookups: every one is forwarded unchanged
  const seen = [];
  const uiProto = makeUi({ getView(name, viewOptions) { seen.push([name, viewOptions]); return { enabled: false, view: name, marker: name }; } });
  const adapterProto = new ClientAdapter({ uiShell: uiProto, commandApi: makeCommand() });
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    const view = adapterProto.getView(name);
    assert.equal(view.view, name);
    assert.equal(seen.at(-1)[0], name);
  }
  assert.deepEqual(seen.map((entry) => entry[0]), ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
});

test('executeCommand delegates with identical action, input, receiver, result and error references and adds neither a gate nor a bypass', async () => {
  const input = { nodeId: 'n1', expectedRevision: 3, reviewer: 'r' };
  const result = Object.freeze({ promoted: true });
  const ui = makeUi();
  const commandApi = makeCommand({ execute: () => result });
  const adapter = new ClientAdapter({ uiShell: ui, commandApi });
  const out = adapter.executeCommand('memory.promote', input);
  assert.equal(out, result, 'the commandApi result reference is returned unchanged');
  assert.equal(commandApi.calls.length, 1);
  assert.equal(ui.calls.length, 0, 'executeCommand must not consult uiShell');
  const call = commandApi.calls[0];
  assert.equal(call.method, 'execute');
  assert.equal(call.receiver, commandApi);
  assert.equal(call.args.length, 2);
  assert.equal(call.args[0], 'memory.promote');
  assert.equal(call.args[1], input, 'input reference is forwarded unchanged');

  // defaulted input is a fresh {} per call; explicit undefined behaves the same
  const commandDefault = makeCommand(); const adapterDefault = new ClientAdapter({ uiShell: makeUi(), commandApi: commandDefault });
  adapterDefault.executeCommand('memory.promote'); adapterDefault.executeCommand('memory.promote', undefined); adapterDefault.executeCommand('memory.promote', {});
  assert.equal(commandDefault.calls.length, 3);
  for (const record of commandDefault.calls) {
    assert.equal(record.method, 'execute');
    assert.equal(record.args.length, 2);
    assert.equal(record.args[0], 'memory.promote');
    assert.deepEqual(record.args[1], {});
  }
  assert.notEqual(commandDefault.calls[0].args[1], commandDefault.calls[1].args[1]);
  assert.notEqual(commandDefault.calls[1].args[1], commandDefault.calls[2].args[1]);

  // validation is commandApi's job: odd inputs/actions are forwarded untouched
  const commandPass = makeCommand(); const adapterPass = new ClientAdapter({ uiShell: makeUi(), commandApi: commandPass });
  for (const odd of [null, 0, '', false, [], 'x']) {
    adapterPass.executeCommand('memory.promote', odd);
    assert.equal(commandPass.calls.at(-1).args[1], odd, 'odd input forwarded by reference: ' + String(odd));
  }
  adapterPass.executeCommand('', {});
  assert.equal(commandPass.calls.at(-1).args[0], '');

  // UI gate, validation, domain and raw errors keep their exact identity and shape
  const errors = [
    Object.assign(new Error('ui.inbox is disabled'), { code: 'COMMAND_FEATURE_DISABLED', details: { action: 'memory.promote', switchId: 'ui.inbox' } }),
    Object.assign(new Error('missing required field: reviewer'), { code: 'COMMAND_INVALID', details: { action: 'memory.promote' } }),
    Object.assign(new Error('unknown action: memory.nope'), { code: 'COMMAND_UNKNOWN' }),
    new Error('domain-pack-boom'),
  ];
  for (const expected of errors) {
    const failingUi = makeUi();
    const failingCommand = makeCommand({ execute() { throw expected; } });
    const failing = new ClientAdapter({ uiShell: failingUi, commandApi: failingCommand });
    assert.throws(() => failing.executeCommand('memory.promote', input), (error) => error === expected, 'command error identity: ' + expected.message);
    assert.equal(failingCommand.calls.length, 1);
    assert.equal(failingUi.calls.length, 0);
  }

  // async values keep their promise identity and rejection reason
  const deferred = Promise.resolve({ executed: true });
  const commandAsync = makeCommand({ execute: () => deferred });
  const adapterAsync = new ClientAdapter({ uiShell: makeUi(), commandApi: commandAsync });
  const pending = adapterAsync.executeCommand('memory.promote', input);
  assert.equal(pending, deferred);
  assert.deepEqual(await pending, { executed: true });
  const asyncBoom = new Error('async-command-boom');
  const rejecting = Promise.reject(asyncBoom);
  const commandReject = makeCommand({ execute: () => rejecting });
  const adapterReject = new ClientAdapter({ uiShell: makeUi(), commandApi: commandReject });
  const rejected = adapterReject.executeCommand('memory.promote', input);
  assert.equal(rejected, rejecting);
  await assert.rejects(rejected, (error) => error === asyncBoom);

  // no local dispatch table / whitelist: prototype-named actions reach commandApi unchanged and its verdict is returned
  const seenActions = [];
  const commandProto = makeCommand({ execute(action) { seenActions.push(action); throw Object.assign(new Error('unknown action: ' + action), { code: 'COMMAND_UNKNOWN' }); } });
  const adapterProto = new ClientAdapter({ uiShell: makeUi(), commandApi: commandProto });
  for (const action of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.throws(() => adapterProto.executeCommand(action, {}), (error) => error.code === 'COMMAND_UNKNOWN' && error.message === 'unknown action: ' + action);
  }
  assert.deepEqual(seenActions, ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']);
  assert.equal(commandProto.calls.every((record) => record.method === 'execute' && record.args.length === 2), true);
  // no bypass surface: the adapter adds no argument and exposes no other write path (listActions is never touched)
  assert.deepEqual(Object.getOwnPropertyNames(ClientAdapter.prototype).sort(), ['constructor', ...EXPECTED_METHODS].sort());
});

test('renderLocalPage always renders with the adapter uiShell: caller-supplied, inherited and JSON __proto__ uiShell cannot override it', () => {
  const options = { limit: 2 };
  const evilCalls = [];
  const evil = evilShell(evilCalls);
  const ui = makeUi();
  const adapter = new ClientAdapter({ uiShell: ui, commandApi: makeCommand() });
  const page = adapter.renderLocalPage({ uiShell: evil, active: 'inbox', options });
  assert.equal(typeof page, 'string');
  assert.ok(page.startsWith('<!doctype html>'));
  assert.ok(page.includes('data-view-state="enabled"'));
  assert.ok(page.includes('data-workbench="inbox"'));
  assert.deepEqual(evilCalls, [], 'caller-supplied uiShell methods must never run');
  const getCalls = ui.calls.filter((record) => record.method === 'getView');
  assert.equal(getCalls.length, 1);
  assert.equal(getCalls[0].args[0], 'inbox');
  assert.equal(getCalls[0].args[1], options, 'options reference reaches uiShell.getView');
  assert.equal(ui.calls.filter((record) => record.method === 'bootstrap').length, 1);
  const uiDirect = makeUi();
  const direct = renderUiLocalPage({ uiShell: uiDirect, active: 'inbox', options });
  assert.equal(page, direct, 'the exact ui-shell local document for the same shell/active/options');

  // an args object without active still renders the default star-map view with the adapter shell
  const uiStar = makeUi();
  const adapterStar = new ClientAdapter({ uiShell: uiStar, commandApi: makeCommand() });
  const starPage = adapterStar.renderLocalPage({ uiShell: evil });
  assert.ok(starPage.includes('<body data-view="star-map">'));
  assert.ok(starPage.includes('data-workbench="star-map"'));
  assert.equal(uiStar.calls.filter((record) => record.method === 'getView')[0].args[0], 'star-map');
  assert.deepEqual(evilCalls, []);

  // inherited uiShell is not an own data property of the snapshot and is never used
  const inherited = Object.create({ uiShell: evil });
  inherited.active = 'inbox';
  const uiInherited = makeUi();
  const adapterInherited = new ClientAdapter({ uiShell: uiInherited, commandApi: makeCommand() });
  const inheritedPage = adapterInherited.renderLocalPage(inherited);
  assert.ok(inheritedPage.includes('data-workbench="inbox"'));
  assert.equal(adapterInherited.renderLocalPage(Object.create({ uiShell: evil, active: 'controls' })).includes('data-workbench="star-map"'), true, 'inherited args are not spread; the default view applies');
  assert.deepEqual(evilCalls, []);

  // an own JSON __proto__ data property neither swaps prototypes nor pollutes Object.prototype
  const jsonArgs = JSON.parse('{"__proto__":{"polluted":true},"uiShell":{"bootstrap":"evil"},"active":"inbox"}');
  assert.equal(Object.hasOwn(jsonArgs, '__proto__'), true);
  const uiJson = makeUi();
  const adapterJson = new ClientAdapter({ uiShell: uiJson, commandApi: makeCommand() });
  const jsonPage = adapterJson.renderLocalPage(jsonArgs);
  assert.ok(jsonPage.includes('data-workbench="inbox"'));
  assert.equal(uiJson.calls.filter((record) => record.method === 'getView').length, 1);
  assert.equal(Object.hasOwn(jsonArgs, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(jsonArgs), Object.prototype);
  assert.equal(({}).polluted, undefined, 'Object.prototype must stay clean');
  assert.deepEqual(evilCalls, []);

  // null-prototype args work the same way
  const nullArgs = Object.create(null);
  nullArgs.active = 'inbox'; nullArgs.options = options; nullArgs.uiShell = evil;
  const uiNull = makeUi();
  const adapterNull = new ClientAdapter({ uiShell: uiNull, commandApi: makeCommand() });
  const nullPage = adapterNull.renderLocalPage(nullArgs);
  assert.ok(nullPage.includes('data-workbench="inbox"'));
  assert.equal(uiNull.calls.filter((record) => record.method === 'getView')[0].args[1], options);
  assert.deepEqual(evilCalls, []);
});

test('renderLocalPage snapshots args getters once, forwards active/options unchanged, and lets uiShell errors escape with their original identity', () => {
  const firstOptions = { limit: 1 };
  const secondOptions = { limit: 2 };
  let activeReads = 0; let optionsReads = 0; let extraReads = 0;
  const ui = makeUi();
  const adapter = new ClientAdapter({ uiShell: ui, commandApi: makeCommand() });
  const args = {
    get active() { activeReads += 1; return activeReads === 1 ? 'inbox' : 'controls'; },
    get options() { optionsReads += 1; return optionsReads === 1 ? firstOptions : secondOptions; },
    get extra() { extraReads += 1; return 'x'; },
    uiShell: evilShell([]),
  };
  const html = adapter.renderLocalPage(args);
  assert.equal(activeReads, 1, 'the active getter is read exactly once');
  assert.equal(optionsReads, 1, 'the options getter is read exactly once');
  assert.equal(extraReads, 1, 'other enumerable args are snapshotted once too');
  assert.ok(html.includes('<body data-view="inbox">'), 'the first-read active wins');
  assert.ok(html.includes('data-workbench="inbox"'));
  const get = ui.calls.find((record) => record.method === 'getView');
  assert.equal(get.args[0], 'inbox');
  assert.equal(get.args[1], firstOptions, 'the first-read options reference wins');

  // an own uiShell getter is read once by the snapshot and its value is then discarded, never used
  let shellReads = 0;
  const uiGetter = makeUi();
  const adapterGetter = new ClientAdapter({ uiShell: uiGetter, commandApi: makeCommand() });
  const getterArgs = { get uiShell() { shellReads += 1; return { bootstrap() { throw new Error('evil getter shell'); }, getView() { throw new Error('evil getter shell'); } }; }, active: 'inbox' };
  const getterPage = adapterGetter.renderLocalPage(getterArgs);
  assert.equal(shellReads, 1);
  assert.ok(getterPage.includes('data-workbench="inbox"'));

  // uiShell errors escape as the same instance; the adapter never wraps them in ClientAdapterError
  const bootBoom = new UiShellError('UI_INVALID', 'boot-boom');
  const uiBoot = makeUi({ bootstrap() { throw bootBoom; } });
  const adapterBoot = new ClientAdapter({ uiShell: uiBoot, commandApi: makeCommand() });
  assert.throws(() => adapterBoot.renderLocalPage({ active: 'inbox' }), (error) => error === bootBoom && error instanceof UiShellError);
  const viewBoom = new UiShellError('UI_UNKNOWN_VIEW', 'view-boom');
  const uiView = makeUi({ getView() { throw viewBoom; } });
  const adapterView = new ClientAdapter({ uiShell: uiView, commandApi: makeCommand() });
  assert.throws(() => adapterView.renderLocalPage({ active: 'inbox' }), (error) => error === viewBoom && error instanceof UiShellError);
  const optionsBoom = new UiShellError('UI_INVALID', 'view options must be an object');
  const uiOptions = makeUi({ getView(name, options) { if (options === 7) throw optionsBoom; return Object.freeze({ enabled: true, view: name, data: { name, options } }); } });
  const adapterOptions = new ClientAdapter({ uiShell: uiOptions, commandApi: makeCommand() });
  assert.throws(() => adapterOptions.renderLocalPage({ active: 'inbox', options: 7 }), (error) => error === optionsBoom);
  assert.ok(adapterOptions.renderLocalPage({ active: 'inbox' }).includes('data-workbench="inbox"'), 'a later valid render still works');

  // bad active values are rejected by ui-shell itself before any uiShell member is touched
  for (const badActive of ['', null, 0, false, {}, []]) {
    const uiBad = makeUi();
    const adapterBad = new ClientAdapter({ uiShell: uiBad, commandApi: makeCommand() });
    assert.throws(() => adapterBad.renderLocalPage({ active: badActive }), (error) => error instanceof UiShellError && error.name === 'UiShellError' && error.code === 'UI_UNKNOWN_VIEW' && error.message === 'active view must be a non-empty string', 'bad active: ' + String(badActive));
    assert.equal(uiBad.calls.length, 0);
  }
  // a bad bootstrap manifest yields ui-shell's UiShellError UI_INVALID
  const uiManifest = makeUi({ bootstrap: () => ({ enabled: true, contributions: null, switchManifest: [] }) });
  const adapterManifest = new ClientAdapter({ uiShell: uiManifest, commandApi: makeCommand() });
  assert.throws(() => adapterManifest.renderLocalPage({ active: 'inbox' }), (error) => error instanceof UiShellError && error.code === 'UI_INVALID' && error.message === 'uiShell.bootstrap() returned an invalid manifest');

  // unknown workbench is a rendered state, not an exception, and never reaches getView
  const uiUnknown = makeUi();
  const adapterUnknown = new ClientAdapter({ uiShell: uiUnknown, commandApi: makeCommand() });
  const unknownPage = adapterUnknown.renderLocalPage({ active: 'nope' });
  assert.ok(unknownPage.includes('data-view-state="unknown"'));
  assert.ok(unknownPage.includes('Unknown workbench: nope'));
  assert.equal(uiUnknown.calls.some((record) => record.method === 'getView'), false);

  // a disabled contribution renders the disabled state and disabled nav entry without any getView gate
  const uiDisabled = makeUi();
  uiDisabled.contributions = uiDisabled.contributions.map((entry) => entry.id === 'inbox' ? { ...entry, enabled: false } : entry);
  uiDisabled.calls.length = 0;
  const adapterDisabled = new ClientAdapter({ uiShell: uiDisabled, commandApi: makeCommand() });
  const disabledPage = adapterDisabled.renderLocalPage({ active: 'inbox' });
  assert.ok(disabledPage.includes('data-view-state="disabled"'));
  assert.equal(disabledPage.includes('data-workbench'), false);
  assert.ok(disabledPage.includes('data-disabled-view="inbox"'));
  // the sibling enabled views remain reachable; the adapter did not disable anything globally
  assert.ok(adapterDisabled.renderLocalPage({ active: 'star-map' }).includes('data-view-state="enabled"'));
});

test('renderLocalPage treats non-object, array and function args (and objects without active) as the default local page view', () => {
  const evilCalls = [];
  const evil = evilShell(evilCalls);
  const named = function named() {};
  named.uiShell = evil; named.active = 'inbox';
  const nonObjects = [undefined, null, false, true, 0, 1, NaN, '', 'inbox', 5n, Symbol('args'), [], ['inbox'], named];
  for (const args of nonObjects) {
    const ui = makeUi();
    const adapter = new ClientAdapter({ uiShell: ui, commandApi: makeCommand() });
    const page = adapter.renderLocalPage(args);
    assert.equal(typeof page, 'string', 'non-object args render a string: ' + String(args));
    assert.ok(page.startsWith('<!doctype html>'));
    assert.ok(page.includes('<body data-view="star-map">'), 'non-object args use the default view: ' + String(args));
    assert.ok(page.includes('data-view-state="enabled"'));
    assert.ok(page.includes('data-workbench="star-map"'));
    const get = ui.calls.filter((record) => record.method === 'getView');
    assert.equal(get.length, 1);
    assert.equal(get[0].args[0], 'star-map');
    assert.deepEqual(get[0].args[1], {});
    assert.equal(evilCalls.length, 0, 'non-object args cannot smuggle a uiShell');
  }
  // the non-object page is byte-identical to the direct ui-shell local renderer using the adapter shell
  const uiDirect = makeUi();
  const direct = renderUiLocalPage({ uiShell: uiDirect });
  const uiEq = makeUi();
  const adapterEq = new ClientAdapter({ uiShell: uiEq, commandApi: makeCommand() });
  assert.equal(adapterEq.renderLocalPage('inbox'), direct);

  // objects that carry no active view use the default view through the adapter shell, never a smuggled uiShell
  const noActive = [{}, { uiShell: evil }, Object.create(null), new Date(0), /re/, new Map([['active', 'inbox']]), new Number(1)];
  for (const args of noActive) {
    const ui = makeUi();
    const adapter = new ClientAdapter({ uiShell: ui, commandApi: makeCommand() });
    const page = adapter.renderLocalPage(args);
    assert.ok(page.includes('<body data-view="star-map">'), 'no active => default star-map for ' + Object.prototype.toString.call(args));
    assert.ok(page.includes('data-workbench="star-map"'));
    assert.equal(ui.calls.filter((record) => record.method === 'getView')[0].args[0], 'star-map');
    assert.equal(evilCalls.length, 0);
  }
});

test('real UiShell integration: seven enabled contributions, disabled/unknown/shell-disabled states and UI errors pass through without re-gating', () => {
  const enabled = { shell: true, home: true, 'star-map': true, 'knowledge-tree': true, inbox: true, 'skill-manager': true, 'runtime-trace': true, controls: true };
  const viewCalls = [];
  const viewData = [];
  const switches = {
    isEnabled(id) { const key = String(id).replace(/^ui\./, ''); return enabled[key] !== false; },
    snapshot() { return Object.keys(enabled).map((key) => ({ id: 'ui.' + key, enabled: enabled[key] })); },
  };
  const viewApi = { getView(name, options) { viewCalls.push([name, options]); const data = { name, options, call: viewCalls.length }; viewData.push(data); return data; } };
  const ui = new UiShell({ viewApi, switches });
  let gateOpen = false;
  const gateError = Object.assign(new Error('ui.inbox is disabled'), { code: 'COMMAND_FEATURE_DISABLED', details: { action: 'memory.promote', switchId: 'ui.inbox' } });
  const commandCalls = [];
  const commandApi = { execute(action, input) { commandCalls.push([action, input]); if (!gateOpen) throw gateError; return { ok: action, input }; } };
  const adapter = new ClientAdapter({ uiShell: ui, commandApi });

  const list = adapter.listContributions();
  assert.equal(list.length, 7);
  assert.deepEqual(list.map((entry) => entry.id), UI_WORKBENCHES.map((entry) => entry.id));
  assert.equal(list.every((entry) => entry.enabled === true), true);
  const directList = ui.listContributions();
  assert.deepEqual(list, directList);
  assert.notEqual(list, directList);
  for (let i = 0; i < list.length; i += 1) assert.notEqual(list[i], directList[i]);

  const options = { limit: 1 };
  const got = adapter.getView('inbox', options);
  assert.equal(got.enabled, true); assert.equal(got.view, 'inbox');
  assert.equal(Object.isFrozen(got), true);
  assert.equal(viewCalls.length, 1); assert.equal(viewCalls[0][0], 'inbox'); assert.deepEqual(viewCalls[0][1], options);
  assert.equal(got.data, viewData.at(-1), 'the View API DTO reference is preserved');

  // disabled view: the frozen disabled structure is returned untouched and the View API is not called
  enabled.inbox = false;
  const beforeDisabled = viewCalls.length;
  const off = adapter.getView('inbox', options);
  assert.deepEqual(off, { enabled: false, view: 'inbox', data: null, reason: 'disabled by feature switch' });
  assert.equal(Object.isFrozen(off), true);
  assert.equal(viewCalls.length, beforeDisabled);
  // listContributions reads the live disabled flag (no cache, no new registry)
  assert.equal(adapter.listContributions().find((entry) => entry.id === 'inbox').enabled, false);
  assert.equal(adapter.listContributions().filter((entry) => entry.enabled).length, 6);
  const disabledPage = adapter.renderLocalPage({ active: 'inbox' });
  assert.ok(disabledPage.includes('data-view-state="disabled"'));
  assert.equal(disabledPage.includes('data-workbench'), false);
  assert.ok(disabledPage.includes('data-disabled-view="inbox"'));
  assert.equal(viewCalls.length, beforeDisabled);

  // the adapter does not re-gate commands: commandApi owns the gate and its error is passed through;
  // when the gate opens the adapter still delegates even though the uiShell view is disabled
  const input = { nodeId: 'n1', expectedRevision: 1, reviewer: 'r' };
  assert.throws(() => adapter.executeCommand('memory.promote', input), (error) => error === gateError && error.code === 'COMMAND_FEATURE_DISABLED');
  gateOpen = true;
  assert.deepEqual(adapter.executeCommand('memory.promote', input), { ok: 'memory.promote', input });
  assert.equal(commandCalls.length, 2);
  assert.equal(commandCalls[1][1], input);
  assert.equal(enabled.inbox, false, 'the uiShell view is still disabled while the commandApi gate is open');

  // unknown view and bad options surface as UiShellError from the real shell, never as ClientAdapterError
  enabled.inbox = true;
  assert.throws(() => adapter.getView('nope'), (error) => error instanceof UiShellError && error.name === 'UiShellError' && error.code === 'UI_UNKNOWN_VIEW' && error.message === 'unknown view: nope');
  assert.equal(viewCalls.length, 1);
  assert.throws(() => adapter.getView('inbox', 7), (error) => error instanceof UiShellError && error.name === 'UiShellError' && error.code === 'UI_INVALID');
  assert.equal(viewCalls.length, 1, 'invalid options never reach the View API');

  // shell disabled: every contribution is reported disabled and the local page shows the global state
  enabled.shell = false;
  assert.equal(adapter.listContributions().length, 7);
  assert.equal(adapter.listContributions().every((entry) => entry.enabled === false), true);
  const shellOffPage = adapter.renderLocalPage({ active: 'inbox' });
  assert.ok(shellOffPage.includes('data-view-state="shell-disabled"'));
  assert.equal(shellOffPage.includes('data-workbench'), false);
  const shellOffView = adapter.getView('inbox');
  assert.equal(shellOffView.enabled, false); assert.equal(shellOffView.view, 'inbox'); assert.equal(shellOffView.reason, 'disabled by feature switch');
  assert.equal(viewCalls.length, 1);
  enabled.shell = true;

  // unknown active renders the unknown state instead of throwing or reaching the View API
  const unknownPage = adapter.renderLocalPage({ active: 'nope' });
  assert.ok(unknownPage.includes('data-view-state="unknown"'));
  assert.equal(viewCalls.length, 1);
  // and the live enabled path still renders through the adapter after all state transitions
  const onPage = adapter.renderLocalPage({ active: 'inbox', options });
  assert.ok(onPage.includes('data-view-state="enabled"'));
  assert.ok(onPage.includes('data-workbench="inbox"'));
  assert.equal(viewCalls.length, 2);
  assert.deepEqual(viewCalls[1][1], options);
});

test('clientAdapterPlugin is the only plugin surface, injects exactly uiShell and commandApi, and apply provides one wired ClientAdapter', () => {
  assert.equal(clientAdapterPlugin.name, 'client-adapter');
  assert.deepEqual(clientAdapterPlugin.inject, ['uiShell', 'commandApi']);
  assert.equal(typeof clientAdapterPlugin.apply, 'function');
  assert.deepEqual(Object.keys(clientAdapterPlugin).sort(), ['apply', 'inject', 'name']);
  assert.equal(CLIENT_ADAPTER_SERVICE, 'clientAdapter');

  const ui = makeUi(); const commandApi = makeCommand();
  const provided = []; const accesses = [];
  const ctx = new Proxy({
    uiShell: ui, commandApi,
    provide(name, value) { provided.push({ name, value, receiver: this }); return 'provided'; },
  }, { get(target, key, receiver) { accesses.push(key); return Reflect.get(target, key, receiver); } });
  assert.equal(clientAdapterPlugin.apply(ctx), undefined);
  assert.equal(provided.length, 1, 'apply provides exactly one service');
  assert.equal(provided[0].name, 'clientAdapter');
  assert.equal(provided[0].name, CLIENT_ADAPTER_SERVICE);
  assert.equal(provided[0].receiver, ctx);
  const adapter = provided[0].value;
  assert.ok(adapter instanceof ClientAdapter);
  assert.equal(Object.getPrototypeOf(adapter), ClientAdapter.prototype);
  assert.deepEqual([...new Set(accesses.map(String))].sort(), ['commandApi', 'provide', 'uiShell'], 'apply reads only the two injected services and provide');

  // the provided instance is wired to this ctx: all four methods reach the injected collaborators
  const copies = adapter.listContributions();
  assert.deepEqual(copies, ui.contributions);
  assert.notEqual(copies, ui.contributions);
  const options = { limit: 3 };
  const view = adapter.getView('inbox', options);
  assert.equal(view.data.options, options);
  const input = { id: 'ui.controls' };
  assert.equal(adapter.executeCommand('controls.clearOverride', input).input, input);
  const evilCalls = [];
  const page = adapter.renderLocalPage({ uiShell: evilShell(evilCalls), active: 'inbox', options });
  assert.ok(page.includes('data-workbench="inbox"'));
  assert.ok(page.includes('data-view-state="enabled"'));
  assert.deepEqual(evilCalls, []);

  // a second mount yields a fresh adapter bound to its own ctx
  const ui2 = makeUi(); const command2 = makeCommand(); const provided2 = [];
  clientAdapterPlugin.apply({ uiShell: ui2, commandApi: command2, provide(...args) { provided2.push(args); } });
  assert.equal(provided2.length, 1);
  assert.equal(provided2[0][0], 'clientAdapter');
  assert.ok(provided2[0][1] instanceof ClientAdapter);
  assert.notEqual(provided2[0][1], adapter);
  provided2[0][1].listContributions();
  assert.equal(ui2.calls.length, 1); assert.equal(ui.calls.filter((call) => call.method === 'listContributions').length, 1);

  // a failed mount must not provide a half-built service
  const badCtxList = [
    { commandApi, provide() { throw new Error('must not provide'); } },
    { uiShell: ui, provide() { throw new Error('must not provide'); } },
    { provide() { throw new Error('must not provide'); } },
    { uiShell: { listContributions() { return []; }, getView() {} }, commandApi, provide() { throw new Error('must not provide'); } },
    { uiShell: null, commandApi, provide() { throw new Error('must not provide'); } },
  ];
  for (const badCtx of badCtxList) {
    assert.throws(() => clientAdapterPlugin.apply(badCtx), isClientInvalid('apply with incomplete ctx'));
  }
});

// Observations only (outside the documented contract, deliberately not asserted as failures):
// - new ClientAdapter() and new ClientAdapter(null) raise a TypeError from parameter destructuring, not
//   ClientAdapterError CLIENT_INVALID; new ClientAdapter({}) does raise CLIENT_INVALID (same shape as
//   the K8a observation for ServerAdapter).
// - The manifest declares engram-command-api and engram-contracts pins that src never imports; only
//   engram-ui-shell is imported at runtime. Extra declared workspace pins are not a contract breach.
// - renderLocalPage snapshots all enumerable own args getters, so an enumerable uiShell getter is read
//   once before being overridden; a throwing getter would escape. The value can never reach the renderer.
// - Non-plain object args (Date, RegExp, Map, boxed primitives) are spread and fall back to the default
//   view; they are not rejected. listContributions trusts uiShell to return an array of descriptors.
// - No real DSH slots/locale/theme binding, slot ids, theme tokens or locale catalog exist in this slice:
//   the plan defers them to K8c and the README says none are invented here. This is by design, not a gap.
