// plan: K8a adversarial tests for engram-server-adapter (packages/adapters/server-adapter).
// Contract: docs/plans/2026-12-23-k8a-server-adapter.md, packages/adapters/server-adapter/README.md,
// engram-contracts SERVER_ADAPTER_CONTRACT / SERVER_ADAPTER_METHODS.
// Stacks: recording disclosure-gate + sleep-runtime stubs (per-method call logs, sentinel results,
// sentinel errors, async promise identity) plus the real workspace import by package name.
// [DEFECT] would mark a confirmed contract gap; no contract-level defect was confirmed in this slice.
// Defensive observations outside the documented contract are listed at the bottom, not asserted.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as contracts from 'engram-contracts';
import * as byName from 'engram-server-adapter';
import { ServerAdapter, ServerAdapterError, SERVER_TOOL_NAMES, serverAdapterPlugin, SERVER_ADAPTER_SERVICE } from '../src/index.js';
import * as byPath from '../src/index.js';

const GATE_DELEGATES = Object.freeze(['propose', 'open', 'find', 'read', 'feedback']);
const GATE_METHODS = Object.freeze(['status', ...GATE_DELEGATES]);
const SLEEP_METHODS = Object.freeze(['status', 'run']);
const EXPECTED_METHODS = Object.freeze(['status', 'propose', 'open', 'find', 'read', 'feedback', 'runSleep', 'sessionEnded', 'listTools', 'buildToolDefinitions', 'callTool']);
const EXPECTED_TOOLS = Object.freeze(['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep']);
const EXPECTED_SERVER_TOOLS = Object.freeze([...EXPECTED_TOOLS, 'engram_remember', 'engram_correct', 'engram_forget']);
const ORGANIZE_PAUSED = Object.freeze({ status: 'paused', enabled: false, available: false, code: 'SERVER_ORGANIZE_UNAVAILABLE', reason: 'autoProduction, graphOrganize and memoryPack are required' });
const EXPECTED_PARAMS = Object.freeze({
  engram_find: Object.freeze({ intent: Object.freeze({ type: 'string', required: true }) }),
  engram_open: Object.freeze({ ref: Object.freeze({ type: 'string', required: true }) }),
  engram_read: Object.freeze({ ref: Object.freeze({ type: 'string', required: true }), full: Object.freeze({ type: 'boolean' }), sections: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }), file: Object.freeze({ type: 'string' }) }),
  engram_feedback: Object.freeze({ ref: Object.freeze({ type: 'string', required: true }), outcome: Object.freeze({ type: 'string', required: true }), note: Object.freeze({ type: 'string' }), actor: Object.freeze({ type: 'string' }) }),
  engram_sleep: Object.freeze({ trigger: Object.freeze({ type: 'string' }) }),
});

const own = (object, key) => Object.hasOwn(object, key);

function makeGate(handlers = {}) {
  const calls = [];
  const gate = { calls, handlers };
  for (const method of GATE_METHODS) {
    gate[method] = function (...args) {
      const record = { method, args, receiver: this };
      calls.push(record);
      const handler = gate.handlers[method];
      const result = typeof handler === 'function' ? handler.apply(this, args) : { sentinel: method, args };
      record.result = result;
      return result;
    };
  }
  return gate;
}
function makeSleep(handlers = {}) {
  const calls = [];
  const sleep = { calls, handlers };
  for (const method of SLEEP_METHODS) {
    sleep[method] = function (...args) {
      const record = { method, args, receiver: this };
      calls.push(record);
      const handler = sleep.handlers[method];
      const result = typeof handler === 'function' ? handler.apply(this, args) : { sleep: method, args };
      record.result = result;
      return result;
    };
  }
  return sleep;
}
function makeAdapter(gateHandlers = {}, sleepHandlers = {}) {
  const gate = makeGate(gateHandlers);
  const sleep = makeSleep(sleepHandlers);
  const adapter = new ServerAdapter({ disclosureGate: gate, sleepRuntime: sleep });
  return { adapter, gate, sleep };
}
const isServerAdapterError = (code) => (error) => error instanceof ServerAdapterError && error.name === 'ServerAdapterError' && error.code === code;

test('public surface matches engram.server.adapter: exact exports, frozen 11-method contract, prototype, error shape', async () => {
  assert.deepEqual(Object.keys(byName).sort(), ['SERVER_ADAPTER_SERVICE', 'SERVER_TOOL_NAMES', 'ServerAdapter', 'ServerAdapterError', 'serverAdapterPlugin']);
  assert.equal('default' in byName, false);
  assert.deepEqual(Object.keys(byPath).sort(), Object.keys(byName).sort());
  for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], 'root and by-path export identity: ' + key);
  for (const deep of ['src/index.js', 'src/server-adapter.js', 'src/plugin.js', 'package.json', 'test/server-adapter.test.js', 'test/k8a-package-boundary.test.js']) {
    await assert.rejects(() => import('engram-server-adapter/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import must be blocked: ' + deep);
  }
  assert.deepEqual(contracts.SERVER_ADAPTER_CONTRACT, { id: 'engram.server.adapter', version: '1.0.0' });
  assert.equal(Object.isFrozen(contracts.SERVER_ADAPTER_CONTRACT), true);
  assert.equal(Object.isFrozen(contracts.SERVER_ADAPTER_METHODS), true);
  assert.deepEqual([...contracts.SERVER_ADAPTER_METHODS], [...EXPECTED_METHODS]);
  assert.equal(contracts.SERVER_ADAPTER_METHODS.length, 11);
  assert.deepEqual(contracts.K8_CONTRACTS, [contracts.SERVER_ADAPTER_CONTRACT, contracts.CLIENT_ADAPTER_CONTRACT]);
  assert.equal(contracts.K8_CONTRACTS[0], contracts.SERVER_ADAPTER_CONTRACT);
  assert.equal(contracts.K8_CONTRACTS[1], contracts.CLIENT_ADAPTER_CONTRACT);
  assert.equal(Object.isFrozen(contracts.K8_CONTRACTS), true);
  assert.throws(() => { contracts.SERVER_ADAPTER_METHODS.push('extra'); }, TypeError);
  assert.throws(() => { contracts.K8_CONTRACTS.push(contracts.SERVER_ADAPTER_CONTRACT); }, TypeError);
  for (const group of ['K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS', 'K5_CONTRACTS', 'K6_CONTRACTS', 'K7_CONTRACTS']) {
    assert.equal(contracts[group].includes(contracts.SERVER_ADAPTER_CONTRACT), false, 'older slice must not include the K8 contract: ' + group);
  }
  const contractsByPath = await import('../../../contracts/src/index.js');
  assert.equal(contractsByPath.SERVER_ADAPTER_CONTRACT, contracts.SERVER_ADAPTER_CONTRACT);
  assert.equal(contractsByPath.SERVER_ADAPTER_METHODS, contracts.SERVER_ADAPTER_METHODS);
  assert.equal(contractsByPath.K8_CONTRACTS, contracts.K8_CONTRACTS);

  assert.deepEqual(Object.getOwnPropertyNames(ServerAdapter.prototype).sort(), ['constructor', ...EXPECTED_METHODS].sort(), 'prototype has exactly the 11 contract methods plus constructor');
  assert.deepEqual(Object.getOwnPropertySymbols(ServerAdapter.prototype), []);
  for (const method of EXPECTED_METHODS) assert.equal(typeof ServerAdapter.prototype[method], 'function', 'ServerAdapter.' + method);
  const instance = makeAdapter().adapter;
  assert.equal(Object.getPrototypeOf(instance), ServerAdapter.prototype);
  assert.deepEqual(Object.getOwnPropertyNames(instance), [], 'no public instance state leaks out');

  assert.equal(Object.getPrototypeOf(ServerAdapterError), Error);
  const detailed = new ServerAdapterError('SERVER_INVALID', 'bad input', { field: 'x' });
  assert.ok(detailed instanceof Error && detailed instanceof ServerAdapterError);
  assert.equal(detailed.name, 'ServerAdapterError');
  assert.equal(detailed.code, 'SERVER_INVALID');
  assert.equal(detailed.message, 'bad input');
  assert.deepEqual(detailed.details, { field: 'x' });
  const bare = new ServerAdapterError('SERVER_TOOL_UNKNOWN');
  assert.equal(bare.message, 'SERVER_TOOL_UNKNOWN');
  assert.equal(own(bare, 'details'), false);
  const undefinedDetails = new ServerAdapterError('SERVER_INVALID', 'msg', undefined);
  assert.equal(own(undefinedDetails, 'details'), false);

  assert.equal(Object.isFrozen(SERVER_TOOL_NAMES), true);
  assert.deepEqual([...SERVER_TOOL_NAMES], [...EXPECTED_SERVER_TOOLS]);
  assert.throws(() => { SERVER_TOOL_NAMES.push('engram_extra'); }, TypeError);
  assert.equal(SERVER_ADAPTER_SERVICE, 'serverAdapter');
});

test('status() is a read-only composition: exactly one status call per service, no delegation, fresh container, raw error', () => {
  const disclosureStatus = { tier: 0, enabled: true };
  const sleepStatus = { enabled: true, sourceConfigured: false };
  const { adapter, gate, sleep } = makeAdapter({ status: () => disclosureStatus }, { status: () => sleepStatus });
  const out = adapter.status();
  assert.deepEqual(out, { disclosure: disclosureStatus, sleep: sleepStatus, organize: ORGANIZE_PAUSED });
  assert.equal(out.disclosure, disclosureStatus, 'status delegates to disclosureGate.status() unchanged');
  assert.equal(out.sleep, sleepStatus, 'status delegates to sleepRuntime.status() unchanged');
  assert.equal(gate.calls.length, 1);
  assert.equal(sleep.calls.length, 1);
  assert.deepEqual(gate.calls.map((call) => call.method), ['status']);
  assert.deepEqual(sleep.calls.map((call) => call.method), ['status']);
  assert.equal(gate.calls[0].receiver, gate);
  assert.equal(sleep.calls[0].receiver, sleep);

  const out2 = adapter.status();
  assert.notEqual(out2, out, 'each status() call returns a fresh container');
  out.disclosure = null;
  out.sleep = null;
  const out3 = adapter.status();
  assert.equal(out3.disclosure, disclosureStatus);
  assert.equal(out3.sleep, sleepStatus);
  assert.equal(gate.calls.length, 3);
  assert.equal(sleep.calls.length, 3);

  const gateBoom = new Error('status-gate-boom');
  const first = makeAdapter({ status: () => { throw gateBoom; } });
  assert.throws(() => first.adapter.status(), (error) => error === gateBoom, 'status must not wrap disclosureGate.status errors');
  assert.equal(first.gate.calls.length, 1);

  const sleepBoom = new Error('status-sleep-boom');
  const second = makeAdapter({}, { status: () => { throw sleepBoom; } });
  assert.throws(() => second.adapter.status(), (error) => error === sleepBoom, 'status must not wrap sleepRuntime.status errors');
  assert.equal(second.sleep.calls.length, 1);
});

test('disclosure delegation is exact pass-through: input/output/error references and exactly one gate call per operation', async () => {
  for (const method of GATE_DELEGATES) {
    const input = { [method]: true };
    const { adapter, gate, sleep } = makeAdapter();
    const out = adapter[method](input);
    assert.equal(gate.calls.length, 1, method + ' calls the gate exactly once');
    const call = gate.calls[0];
    assert.equal(call.method, method);
    assert.equal(call.receiver, gate);
    assert.equal(call.args.length, 1);
    assert.equal(call.args[0], input);
    assert.equal(out, call.result);
    assert.equal(sleep.calls.length, 0);
    for (const record of gate.calls) assert.equal(record.method, method, method + ' must not invoke any other gate method');

    const { adapter: noArg, gate: noArgGate } = makeAdapter();
    noArg[method]();
    assert.deepEqual(noArgGate.calls[0].args, [undefined]);

    const boom = new Error(method + '-boom');
    const { adapter: failing, gate: failingGate } = makeAdapter({ [method]() { throw boom; } });
    assert.throws(() => failing[method](input), (error) => error === boom, method + ' must not wrap the gate error');
    assert.equal(failingGate.calls.length, 1);
    assert.equal(failingGate.calls[0].args[0], input);

    const sentinelResult = { resolved: method };
    const { adapter: valueOut, gate: valueGate } = makeAdapter({ [method]: () => sentinelResult });
    assert.equal(valueOut[method](input), sentinelResult);
    assert.equal(valueGate.calls.length, 1);

    const deferred = Promise.resolve({ async: method });
    const { adapter: asyncOut, gate: asyncGate } = makeAdapter({ [method]: () => deferred });
    const promise = asyncOut[method](input);
    assert.equal(promise, deferred, method + ' must hand back the same promise');
    assert.equal(asyncGate.calls.length, 1);
    assert.deepEqual(await promise, { async: method });
  }

  const { adapter, gate, sleep } = makeAdapter();
  gate.handlers.find = () => null;
  assert.equal(adapter.find({ intent: 'a' }), null);
  assert.equal(adapter.propose('query'), gate.calls.at(-1).result);
  assert.equal(gate.calls.at(-1).args[0], 'query');
  assert.equal(adapter.open(null), gate.calls.at(-1).result);
  assert.equal(gate.calls.at(-1).args[0], null);
  assert.equal(gate.calls.map((call) => call.method).join(','), 'find,propose,open');
  assert.equal(sleep.calls.length, 0);
});

test('runSleep defaults trigger to manual on a copy, preserves explicit triggers and other fields, and returns/throws the sleep result identically', () => {
  const result = { sleepResult: true };
  const boom = new Error('sleep-boom');
  const { adapter, gate, sleep } = makeAdapter({}, { run: () => result });
  const input = { sourceId: 's-1', limit: 3, nested: { a: 1 } };
  const before = structuredClone(input);
  const out = adapter.runSleep(input);
  assert.equal(out, result);
  assert.equal(sleep.calls.length, 1);
  assert.equal(sleep.calls[0].method, 'run');
  assert.equal(sleep.calls[0].receiver, sleep);
  const received = sleep.calls[0].args[0];
  assert.deepEqual(received, { sourceId: 's-1', limit: 3, nested: { a: 1 }, trigger: 'manual' });
  assert.notEqual(received, input, 'defaulting must not be done by mutating the caller object');
  assert.deepEqual(input, before);
  assert.equal(own(input, 'trigger'), false);
  assert.equal(gate.calls.length, 0);

  adapter.runSleep();
  assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'manual' });
  adapter.runSleep(undefined);
  assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'manual' });
  adapter.runSleep({});
  assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'manual' });
  adapter.runSleep({ trigger: undefined, limit: 9 });
  assert.deepEqual(sleep.calls.at(-1).args[0], { limit: 9, trigger: 'manual' });

  for (const trigger of ['manual', 'silence', 'session-end', 'scheduled', 'timer', 'custom', '', null, 0]) {
    const explicit = { sourceId: 's-2', trigger, limit: 7 };
    const snapshot = structuredClone(explicit);
    adapter.runSleep(explicit);
    const got = sleep.calls.at(-1).args[0];
    assert.deepEqual(got, { sourceId: 's-2', trigger, limit: 7 }, 'explicit trigger must be preserved: ' + String(trigger));
    assert.deepEqual(explicit, snapshot, 'input must stay unmutated: ' + String(trigger));
  }

  const frozen = Object.freeze({ sourceId: 'frozen', limit: 1 });
  adapter.runSleep(frozen);
  assert.deepEqual(sleep.calls.at(-1).args[0], { sourceId: 'frozen', limit: 1, trigger: 'manual' });
  assert.equal(own(frozen, 'trigger'), false);

  const callCount = sleep.calls.length;
  sleep.handlers.run = () => { throw boom; };
  assert.throws(() => adapter.runSleep({ sourceId: 'err' }), (error) => error === boom, 'runSleep must not wrap sleepRuntime.run errors');
  assert.equal(sleep.calls.length, callCount + 1);
  assert.equal(gate.calls.length, 0);

  const { adapter: nullOut, sleep: nullSleep } = makeAdapter({}, { run: () => null });
  assert.equal(nullOut.runSleep({}), null);
  assert.equal(nullSleep.calls.length, 1);
});

test('sessionEnded copies a plain input, forces trigger to session-end while keeping every other field, and stays delegated otherwise', () => {
  const result = { ended: true };
  const boom = new Error('session-end-boom');
  const { adapter, gate, sleep } = makeAdapter({}, { run: () => result });
  const cases = [
    [{}, { trigger: 'session-end' }],
    [{ sourceId: 's', limit: 4 }, { sourceId: 's', limit: 4, trigger: 'session-end' }],
    [{ sourceId: 's', trigger: 'manual', limit: 4 }, { sourceId: 's', trigger: 'session-end', limit: 4 }],
    [{ trigger: 'timer', leaseMs: 5 }, { trigger: 'session-end', leaseMs: 5 }],
    [{ trigger: undefined, sourceId: 's' }, { sourceId: 's', trigger: 'session-end' }],
    [{ trigger: null, sourceId: 's' }, { sourceId: 's', trigger: 'session-end' }],
    [{ nested: { x: 1 }, extra: ['a'] }, { nested: { x: 1 }, extra: ['a'], trigger: 'session-end' }],
  ];
  let calls = 0;
  for (const [input, expected] of cases) {
    const snapshot = structuredClone(input);
    const out = adapter.sessionEnded(input);
    calls += 1;
    assert.equal(sleep.calls.length, calls);
    assert.equal(out, result, 'sessionEnded returns the sleep result unchanged');
    assert.equal(sleep.calls.at(-1).method, 'run');
    assert.deepEqual(sleep.calls.at(-1).args[0], expected);
    assert.deepEqual(input, snapshot, 'sessionEnded must not mutate the caller input');
    assert.equal(own(input, 'trigger') && input.trigger === 'session-end' && snapshot.trigger !== 'session-end', false);
  }
  adapter.sessionEnded();
  assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'session-end' });
  adapter.sessionEnded(undefined);
  assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'session-end' });

  const frozen = Object.freeze({ sourceId: 's', trigger: 'manual' });
  adapter.sessionEnded(frozen);
  assert.deepEqual(sleep.calls.at(-1).args[0], { sourceId: 's', trigger: 'session-end' });
  assert.equal(frozen.trigger, 'manual');

  // [REGRESSION] non-plain inputs must not bypass the trigger force: harden to SERVER_INVALID, no sleep call
  const nullProto = Object.create(null);
  nullProto.sourceId = 'null-proto';
  nullProto.trigger = 'manual';
  adapter.sessionEnded(nullProto);
  assert.deepEqual(sleep.calls.at(-1).args[0], { sourceId: 'null-proto', trigger: 'session-end' });

  class Box { constructor() { this.sourceId = 'box'; this.trigger = 'manual'; } }
  const rejectedInputs = [null, [], new Box(), new Date(), Object.create({ trigger: 'manual' })];
  const beforeRejected = sleep.calls.length;
  for (const rejected of rejectedInputs) {
    assert.throws(() => adapter.sessionEnded(rejected), (error) => {
      assert.ok(error instanceof ServerAdapterError, 'non-plain sessionEnded input must raise ServerAdapterError');
      assert.equal(error.name, 'ServerAdapterError');
      assert.equal(error.code, 'SERVER_INVALID');
      assert.equal(typeof error.message, 'string');
      assert.ok(error.message.length > 0);
      return true;
    }, 'non-plain sessionEnded input: ' + Object.prototype.toString.call(rejected));
  }
  assert.equal(sleep.calls.length, beforeRejected, 'rejected non-plain sessionEnded inputs must not reach sleepRuntime.run');
  assert.equal(gate.calls.length, 0);

  const countBeforeError = sleep.calls.length;
  sleep.handlers.run = () => { throw boom; };
  assert.throws(() => adapter.sessionEnded({ sourceId: 's' }), (error) => error === boom, 'sessionEnded must not wrap sleepRuntime.run errors');
  assert.equal(sleep.calls.length, countBeforeError + 1);
  assert.equal(gate.calls.length, 0);

  const { adapter: nullOut, sleep: nullSleep } = makeAdapter({}, { run: () => null });
  assert.equal(nullOut.sessionEnded({ sourceId: 's' }), null);
  assert.equal(nullSleep.calls.length, 1);
});

test('callTool maps only the five whitelisted names, passes args/results/errors through, and rejects unknown or prototype names without touching dependencies', async () => {
  const direct = [
    ['engram_find', 'find'],
    ['engram_open', 'open'],
    ['engram_read', 'read'],
    ['engram_feedback', 'feedback'],
  ];
  for (const [tool, method] of direct) {
    const { adapter, gate, sleep } = makeAdapter();
    const args = { tool, nested: { one: 1 } };
    const before = structuredClone(args);
    const out = adapter.callTool(tool, args);
    assert.equal(gate.calls.length, 1, tool + ' must call exactly one gate method');
    const call = gate.calls[0];
    assert.equal(call.method, method);
    assert.equal(call.receiver, gate);
    assert.equal(call.args.length, 1);
    assert.equal(call.args[0], args, tool + ' must pass the args object by reference');
    assert.equal(out, call.result);
    assert.deepEqual(args, before);
    assert.equal(sleep.calls.length, 0);
  }

  {
    const { adapter, gate } = makeAdapter();
    adapter.callTool('engram_find');
    assert.equal(gate.calls.length, 1);
    assert.deepEqual(gate.calls[0].args, [{}]);
  }

  {
    const { adapter, gate, sleep } = makeAdapter();
    const args = { sourceId: 's', limit: 2 };
    const before = structuredClone(args);
    const out = adapter.callTool('engram_sleep', args);
    assert.equal(sleep.calls.length, 1);
    assert.equal(sleep.calls[0].method, 'run');
    assert.equal(gate.calls.length, 0);
    assert.deepEqual(sleep.calls[0].args[0], { sourceId: 's', limit: 2, trigger: 'manual' });
    assert.deepEqual(args, before);
    assert.equal(out, sleep.calls[0].result);

    adapter.callTool('engram_sleep', { trigger: 'session-end', sourceId: 's', limit: 2 });
    assert.equal(sleep.calls.length, 2);
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'session-end', sourceId: 's', limit: 2 });

    adapter.callTool('engram_sleep', { trigger: 'silence', sourceId: 's' });
    assert.equal(sleep.calls.length, 3);
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'silence', sourceId: 's' });

    adapter.callTool('engram_sleep');
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'manual' });
    adapter.callTool('engram_sleep', {});
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'manual' });
    adapter.callTool('engram_sleep', { trigger: undefined, sourceId: 'u' });
    assert.deepEqual(sleep.calls.at(-1).args[0], { sourceId: 'u', trigger: 'manual' });
    assert.equal(sleep.calls.length, 6);
    assert.equal(gate.calls.length, 0);
  }

  {
    const { adapter, gate, sleep } = makeAdapter();
    const unknownNames = ['', 'nope', 'engram_unknown', 'engram_FIND', 'ENGRAM_FIND', 'engram_find ', ' engram_find', 'engram_find2', 'engram_open2', 'engram_sleep2', 'constructor', '__proto__', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'then', 'length', 'engram_find' + String.fromCharCode(10)];
    const nonStrings = [null, undefined, 0, 1, true, false, {}, [], ['engram_find'], () => {}, Symbol('engram_find'), 10n];
    for (const name of [...unknownNames, ...nonStrings]) {
      assert.throws(() => adapter.callTool(name, {}), (error) => {
        assert.ok(error instanceof ServerAdapterError, 'unknown name must raise ServerAdapterError: ' + String(name));
        assert.equal(error.name, 'ServerAdapterError');
        assert.equal(error.code, 'SERVER_TOOL_UNKNOWN');
        assert.equal(error.message, 'unknown tool: ' + String(name));
        return true;
      });
    }
    assert.equal(gate.calls.length, 0);
    assert.equal(sleep.calls.length, 0);

    // [REGRESSION] names whose String() coercion throws must not leak that raw error
    const throwing = { toString() { throw new Error('to-string-boom'); } };
    assert.throws(() => adapter.callTool(throwing, {}), (error) => error instanceof ServerAdapterError && error.code === 'SERVER_TOOL_UNKNOWN' && error.message === 'unknown tool: [unprintable]');
    assert.throws(() => adapter.callTool(Object.create(null), {}), (error) => error instanceof ServerAdapterError && error.code === 'SERVER_TOOL_UNKNOWN' && error.message === 'unknown tool: [unprintable]');
    assert.equal(gate.calls.length, 0);
    assert.equal(sleep.calls.length, 0);
  }

  for (const [tool, method] of direct) {
    const boom = new Error(tool + '-boom');
    const { adapter, gate } = makeAdapter({ [method]() { throw boom; } });
    assert.throws(() => adapter.callTool(tool, { anything: true }), (error) => error === boom, tool + ' must rethrow the same error');
    assert.equal(gate.calls.length, 1);
  }
  {
    const boom = new Error('sleep-call-boom');
    const { adapter, sleep } = makeAdapter({}, { run() { throw boom; } });
    assert.throws(() => adapter.callTool('engram_sleep', { sourceId: 's' }), (error) => error === boom);
    assert.throws(() => adapter.callTool('engram_sleep', { trigger: 'session-end' }), (error) => error === boom);
    assert.equal(sleep.calls.length, 2);
    assert.deepEqual(sleep.calls.map((call) => call.args[0].trigger), ['manual', 'session-end']);
  }
  {
    const boom = new Error('async-call-boom');
    const rejecting = Promise.reject(boom);
    const { adapter, gate } = makeAdapter({ find: () => rejecting });
    const returned = adapter.callTool('engram_find', { intent: 'x' });
    assert.equal(returned, rejecting, 'callTool must hand back the dependency promise untouched');
    assert.equal(gate.calls.length, 1);
    await assert.rejects(returned, (error) => error === boom);
  }
});

test('listTools returns five exact, fresh descriptors with fully deep-copied parameter schemas; edits never reach later catalogue or definition copies', () => {
  const { adapter, gate, sleep } = makeAdapter();
  const tools = adapter.listTools();
  assert.ok(Array.isArray(tools));
  assert.equal(tools.length, 5);
  assert.deepEqual(tools.map((tool) => tool.name), [...EXPECTED_TOOLS]);
  assert.deepEqual(tools.map((tool) => tool.name), [...SERVER_TOOL_NAMES].filter((name) => EXPECTED_TOOLS.includes(name)));
  assert.equal(gate.calls.length + sleep.calls.length, 0, 'listing tools performs no dependency calls');

  for (const tool of tools) {
    assert.deepEqual(Object.keys(tool).sort(), ['description', 'name', 'parameters'], tool.name + ' descriptor keys');
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.trim().length > 0);
    const expected = EXPECTED_PARAMS[tool.name];
    assert.ok(expected, tool.name + ' is one of the five expected tools');
    assert.deepEqual(Object.keys(tool.parameters).sort(), Object.keys(expected).sort(), tool.name + ' parameter set');
    for (const [key, schema] of Object.entries(tool.parameters)) {
      const spec = expected[key];
      const expectedKeys = ['description', 'type'];
      if (spec.required) expectedKeys.push('required');
      if (spec.items) expectedKeys.push('items');
      assert.deepEqual(Object.keys(schema).sort(), expectedKeys.sort(), tool.name + '.' + key + ' schema keys');
      assert.equal(schema.type, spec.type, tool.name + '.' + key + ' type');
      assert.equal(typeof schema.description, 'string');
      assert.ok(schema.description.trim().length > 0);
      if (spec.required) assert.equal(schema.required, true, tool.name + '.' + key + ' is required');
      else assert.equal(own(schema, 'required'), false, tool.name + '.' + key + ' must not be marked required');
      if (spec.items) assert.deepEqual(schema.items, spec.items);
    }
  }
  const descriptions = tools.map((tool) => tool.description);
  assert.equal(new Set(descriptions).size, 5, 'the five descriptions are distinct');

  const snapshot = structuredClone(tools);
  const again = adapter.listTools();
  assert.notEqual(again, tools);
  for (let i = 0; i < tools.length; i += 1) {
    assert.notEqual(again[i], tools[i]);
    assert.deepEqual(again[i], snapshot[i]);
    assert.notEqual(again[i].parameters, tools[i].parameters);
    for (const key of Object.keys(tools[i].parameters)) assert.notEqual(again[i].parameters[key], tools[i].parameters[key], tools[i].name + '.' + key + ' schema must be a fresh object');
  }
  assert.notEqual(again[2].parameters.sections.items, tools[2].parameters.sections.items, 'nested items schema must be a fresh object too');

  tools[0].name = 'hacked';
  tools[0].description = 'hacked';
  tools[0].parameters.intent.type = 'number';
  tools[0].parameters.intent.description = 'hacked';
  tools[0].parameters.extra = { type: 'boolean' };
  delete tools[0].parameters.intent.required;
  tools[2].parameters.sections.type = 'string';
  tools[2].parameters.sections.items.type = 'number';
  tools[2].parameters.sections.items.description = 'hacked';
  tools[2].parameters.sections.items.extra = true;
  tools[3].parameters.outcome.required = false;
  tools[4].parameters.trigger.description = 'hacked';
  tools.length = 1;

  const fresh = adapter.listTools();
  assert.deepEqual(fresh, snapshot, 'a fresh listTools() must equal the pre-mutation snapshot');
  assert.deepEqual(fresh.map((tool) => tool.name), [...EXPECTED_TOOLS]);
  assert.equal(fresh[0].parameters.intent.required, true);
  assert.equal(fresh[2].parameters.sections.items.type, 'string');
  const seen = [];
  adapter.buildToolDefinitions((spec) => { seen.push(spec); return spec; });
  assert.equal(seen.length, 5);
  for (let i = 0; i < seen.length; i += 1) assert.deepEqual(seen[i].parameters, snapshot[i].parameters, 'buildToolDefinitions must not see mutated catalogue parameters: ' + seen[i].name);
});

test('buildToolDefinitions invokes defineTool exactly five times in catalogue order with isolated spec objects and returns its results unchanged', () => {
  const { adapter, gate, sleep } = makeAdapter();
  const tools = adapter.listTools();
  const seen = [];
  const defined = [];
  const defineTool = (spec) => { seen.push(spec); const token = { tag: 'defined-' + seen.length, name: spec.name }; defined.push(token); return token; };
  const defs = adapter.buildToolDefinitions(defineTool);
  assert.equal(seen.length, 5);
  assert.equal(defs.length, 5);
  assert.equal(gate.calls.length + sleep.calls.length, 0, 'building definitions must not call dependencies');
  for (let i = 0; i < 5; i += 1) {
    assert.equal(defs[i], defined[i], 'the returned array must preserve the host defineTool results in order');
    assert.equal(seen[i].name, tools[i].name);
    assert.equal(seen[i].name, EXPECTED_TOOLS[i]);
    assert.equal(seen[i].description, tools[i].description);
    assert.deepEqual(Object.keys(seen[i]).sort(), ['description', 'execute', 'name', 'output', 'parameters']);
    assert.deepEqual(seen[i].parameters, tools[i].parameters);
    assert.notEqual(seen[i], tools[i]);
    assert.notEqual(seen[i].parameters, tools[i].parameters);
    for (const key of Object.keys(tools[i].parameters)) {
      assert.notEqual(seen[i].parameters[key], tools[i].parameters[key], seen[i].name + '.' + key + ' definition schema must not alias listTools output');
      if (tools[i].parameters[key].items) assert.notEqual(seen[i].parameters[key].items, tools[i].parameters[key].items, seen[i].name + '.' + key + ' items schema must not alias listTools output');
    }
    assert.deepEqual(Object.keys(seen[i].output).sort(), ['render', 'schema']);
    assert.deepEqual(seen[i].output.schema, { type: 'object', additionalProperties: true });
    assert.equal(typeof seen[i].output.render, 'function');
    assert.equal(typeof seen[i].execute, 'function');
  }
  for (let i = 0; i < 5; i += 1) {
    for (let j = i + 1; j < 5; j += 1) {
      assert.notEqual(seen[i], seen[j]);
      assert.notEqual(seen[i].parameters, seen[j].parameters);
      assert.notEqual(seen[i].output, seen[j].output);
      assert.notEqual(seen[i].output.schema, seen[j].output.schema);
      assert.notEqual(seen[i].output.render, seen[j].output.render);
      assert.notEqual(seen[i].execute, seen[j].execute);
    }
  }
  const expectedItems = seen.filter((spec) => spec.name === 'engram_read').map((spec) => spec.parameters.sections.items);
  assert.equal(expectedItems.length, 1);
  assert.notEqual(expectedItems[0], tools[2].parameters.sections.items);

  seen[0].parameters.intent.type = 'number';
  seen[0].parameters.extra = { type: 'string' };
  seen[2].parameters.sections.items.type = 'number';
  const second = [];
  adapter.buildToolDefinitions((spec) => { second.push(spec); return spec; });
  assert.equal(second.length, 5);
  assert.equal(second[0].parameters.intent.type, 'string');
  assert.equal(own(second[0].parameters, 'extra'), false);
  assert.equal(second[2].parameters.sections.items.type, 'string');
  assert.equal(second[0].parameters.intent.required, true);
});

test('buildToolDefinitions output render ignores args and emits one text block containing JSON.stringify(value)', () => {
  const { adapter } = makeAdapter();
  const seen = [];
  adapter.buildToolDefinitions((spec) => { seen.push(spec); return spec; });
  assert.deepEqual(seen.map((spec) => spec.output.schema), Array.from({ length: 5 }, () => ({ type: 'object', additionalProperties: true })));
  const values = [{ ok: true }, [1, 'two', null], 'plain string', 0, -1.5, false, null, { nested: { text: 'line\n"quoted" 中文' } }, {}];
  for (const spec of seen) {
    for (const value of values) {
      const rendered = spec.output.render({ any: 'args' }, value);
      assert.ok(Array.isArray(rendered));
      assert.equal(rendered.length, 1);
      assert.equal(rendered[0].type, 'text');
      assert.equal(rendered[0].text, JSON.stringify(value));
      assert.deepEqual(Object.keys(rendered[0]).sort(), ['text', 'type']);
    }
    assert.deepEqual(spec.output.render({}, { a: 1 }), spec.output.render({ different: true }, { a: 1 }), 'render must ignore its args argument');
  }
});

test('each definition execute(...) goes through the live callTool and reaches the right dependency with identical args, results and errors', async () => {
  {
    const { adapter } = makeAdapter();
    const defs = adapter.buildToolDefinitions((spec) => spec);
    assert.deepEqual(defs.map((def) => def.name), [...EXPECTED_TOOLS]);
    const seen = [];
    const sentinel = { viaCallTool: true };
    const original = adapter.callTool;
    adapter.callTool = function (name, args) { seen.push({ name, args, receiver: this }); return sentinel; };
    for (const def of defs) {
      const args = { for: def.name };
      const execute = def.execute;
      assert.equal(execute(args), sentinel, 'execute must return the callTool result for ' + def.name);
      const call = seen.at(-1);
      assert.equal(call.name, def.name);
      assert.equal(call.args, args);
      assert.equal(call.receiver, adapter);
    }
    assert.equal(seen.length, 5);
    adapter.callTool = original;
  }

  {
    const { adapter, gate, sleep } = makeAdapter();
    const defs = adapter.buildToolDefinitions((spec) => spec);
    const routes = [['engram_find', 'find'], ['engram_open', 'open'], ['engram_read', 'read'], ['engram_feedback', 'feedback']];
    for (let i = 0; i < routes.length; i += 1) {
      const [, method] = routes[i];
      const args = { marker: routes[i][0] };
      const execute = defs[i].execute;
      const out = execute(args);
      const call = gate.calls.at(-1);
      assert.equal(gate.calls.length, i + 1);
      assert.equal(call.method, method);
      assert.equal(call.receiver, gate);
      assert.equal(call.args.length, 1);
      assert.equal(call.args[0], args);
      assert.equal(out, call.result);
      assert.equal(sleep.calls.length, 0);
    }
    const sleepExecute = defs[4].execute;
    const sleepArgs = { sourceId: 's', limit: 2 };
    const before = structuredClone(sleepArgs);
    assert.equal(sleepExecute(sleepArgs), sleep.calls[0].result);
    assert.equal(sleep.calls.length, 1);
    assert.deepEqual(sleep.calls[0].args[0], { sourceId: 's', limit: 2, trigger: 'manual' });
    assert.deepEqual(sleepArgs, before);
    sleepExecute({ trigger: 'session-end', sourceId: 's' });
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'session-end', sourceId: 's' });
    sleepExecute({ trigger: 'silence', sourceId: 's' });
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'silence', sourceId: 's' });
    assert.equal(sleep.calls.length, 3);
    assert.equal(gate.calls.length, 4);
    sleepExecute();
    assert.deepEqual(sleep.calls.at(-1).args[0], { trigger: 'manual' });
    defs[0].execute();
    assert.deepEqual(gate.calls.at(-1).args, [{}]);
  }

  {
    const { adapter, gate, sleep } = makeAdapter();
    const defs = adapter.buildToolDefinitions((spec) => spec);
    const gateBoom = new Error('gate-execute-boom');
    gate.handlers.find = () => { throw gateBoom; };
    assert.throws(() => defs[0].execute({ intent: 'x' }), (error) => error === gateBoom, 'gate errors must escape execute untouched');
    assert.equal(gate.calls.length, 1);
    const sleepBoom = new Error('sleep-execute-boom');
    sleep.handlers.run = () => { throw sleepBoom; };
    assert.throws(() => defs[4].execute({ sourceId: 's' }), (error) => error === sleepBoom);
    assert.throws(() => defs[4].execute({ trigger: 'session-end' }), (error) => error === sleepBoom);
    assert.equal(sleep.calls.length, 2);
    assert.deepEqual(sleep.calls.map((call) => call.args[0].trigger), ['manual', 'session-end']);
    const asyncBoom = new Error('async-execute-boom');
    const rejecting = Promise.reject(asyncBoom);
    gate.handlers.read = () => rejecting;
    const pending = defs[2].execute({ ref: 'r' });
    assert.equal(pending, rejecting);
    await assert.rejects(pending, (error) => error === asyncBoom);
    delete gate.handlers.find;
    assert.ok(defs[0].execute({ intent: 'again' }));
    assert.equal(gate.calls.at(-1).method, 'find');
  }
});

test('buildToolDefinitions rejects missing or non-function defineTool with SERVER_INVALID; defineTool errors propagate untouched and no dependencies are touched', () => {
  const { adapter, gate, sleep } = makeAdapter();
  const invalid = [undefined, null, 0, 1, true, false, '', 'defineTool', {}, [], [() => {}], Symbol('defineTool')];
  for (const value of invalid) {
    assert.throws(() => adapter.buildToolDefinitions(value), (error) => {
      assert.ok(error instanceof ServerAdapterError);
      assert.equal(error.name, 'ServerAdapterError');
      assert.equal(error.code, 'SERVER_INVALID');
      assert.equal(typeof error.message, 'string');
      assert.ok(error.message.length > 0);
      assert.match(error.message, /defineTool/);
      return true;
    }, 'invalid defineTool: ' + String(value));
  }
  assert.throws(() => adapter.buildToolDefinitions(), isServerAdapterError('SERVER_INVALID'));
  assert.equal(gate.calls.length + sleep.calls.length, 0);

  const boom = new Error('defineTool-boom');
  let invocations = 0;
  let received;
  assert.throws(() => adapter.buildToolDefinitions((spec) => { invocations += 1; received = spec; throw boom; }), (error) => error === boom, 'a throwing defineTool must not be wrapped');
  assert.equal(invocations, 1);
  assert.equal(received.name, 'engram_find');
  assert.equal(gate.calls.length + sleep.calls.length, 0);

  let calls = 0;
  const defs = adapter.buildToolDefinitions(() => { calls += 1; return undefined; });
  assert.equal(calls, 5);
  assert.deepEqual(defs, [undefined, undefined, undefined, undefined, undefined]);
});

test('constructor rejects every missing or non-function disclosure dependency and every invalid non-null sleepRuntime with SERVER_INVALID, and accepts class-instance services', () => {
  const checkInvalid = (options, label) => {
    assert.throws(() => new ServerAdapter(options), (error) => {
      assert.ok(error instanceof ServerAdapterError, label + ' must raise ServerAdapterError');
      assert.equal(error.name, 'ServerAdapterError');
      assert.equal(error.code, 'SERVER_INVALID');
      assert.equal(typeof error.message, 'string');
      assert.ok(error.message.length > 0);
      assert.equal(own(error, 'details'), false);
      return true;
    }, label);
  };
  const fullGate = makeGate();
  const fullSleep = makeSleep();
  for (const method of GATE_METHODS) {
    for (const replacement of [undefined, null, 'x', 1, true, {}, []]) {
      const gate = makeGate();
      if (replacement === undefined) delete gate[method]; else gate[method] = replacement;
      checkInvalid({ disclosureGate: gate, sleepRuntime: fullSleep }, 'gate.' + method + ' = ' + String(replacement));
    }
  }
  for (const method of SLEEP_METHODS) {
    for (const replacement of [undefined, null, 'x', 1, true, {}, []]) {
      const sleep = makeSleep();
      if (replacement === undefined) delete sleep[method]; else sleep[method] = replacement;
      checkInvalid({ disclosureGate: fullGate, sleepRuntime: sleep }, 'sleep.' + method + ' = ' + String(replacement));
    }
  }
  checkInvalid({ sleepRuntime: fullSleep }, 'missing disclosureGate');
  checkInvalid({}, 'empty options');
  checkInvalid({ disclosureGate: {}, sleepRuntime: fullSleep }, 'empty gate');
  checkInvalid({ disclosureGate: fullGate, sleepRuntime: {} }, 'empty sleep');
  assert.equal(fullGate.calls.length + fullSleep.calls.length, 0, 'construction must not call any dependency method');

  class Gate {
    constructor() { this.calls = []; }
    status() { this.calls.push(['status']); return { tier: 1 }; }
    propose(input) { this.calls.push(['propose', input]); return { proposed: input }; }
    open(input) { this.calls.push(['open', input]); return { opened: input }; }
    find(input) { this.calls.push(['find', input]); return { found: input }; }
    read(input) { this.calls.push(['read', input]); return { read: input }; }
    feedback(input) { this.calls.push(['feedback', input]); return { feedback: input }; }
  }
  class Sleep {
    constructor() { this.calls = []; }
    status() { this.calls.push(['status']); return { enabled: false }; }
    run(input) { this.calls.push(['run', input]); return { ran: input }; }
  }
  const gate = new Gate();
  const sleep = new Sleep();
  const adapter = new ServerAdapter({ disclosureGate: gate, sleepRuntime: sleep });
  const input = { intent: 'proto' };
  assert.deepEqual(adapter.status(), { disclosure: { tier: 1 }, sleep: { enabled: false }, organize: ORGANIZE_PAUSED });
  assert.deepEqual(adapter.find(input), { found: input });
  assert.equal(gate.calls.at(-1)[1], input);
  assert.deepEqual(adapter.runSleep({ sourceId: 's' }), { ran: { sourceId: 's', trigger: 'manual' } });
  assert.deepEqual(sleep.calls.at(-1), ['run', { sourceId: 's', trigger: 'manual' }]);
});

test('serverAdapterPlugin requires disclosureGate, declares optional sleepRuntime and apply provides one wired ServerAdapter', () => {
  assert.equal(serverAdapterPlugin.name, 'server-adapter');
  assert.deepEqual([...serverAdapterPlugin.inject], ['disclosureGate']);
  assert.deepEqual([...serverAdapterPlugin.optional], ['sleepRuntime', 'autoProduction', 'graphOrganize', 'memoryPack']);
  assert.equal(typeof serverAdapterPlugin.apply, 'function');
  assert.equal(SERVER_ADAPTER_SERVICE, 'serverAdapter');

  const gate = makeGate();
  const sleep = makeSleep();
  const provided = [];
  const accesses = [];
  const ctx = new Proxy({
    disclosureGate: gate,
    sleepRuntime: sleep,
    get(name) { return name === 'sleepRuntime' ? sleep : undefined; },
    provide(name, value) { provided.push({ name, value, receiver: this }); },
  }, { get(target, key, receiver) { accesses.push(key); return Reflect.get(target, key, receiver); } });
  assert.equal(serverAdapterPlugin.apply(ctx), undefined);
  assert.equal(provided.length, 1);
  assert.equal(provided[0].name, 'serverAdapter');
  assert.equal(provided[0].name, SERVER_ADAPTER_SERVICE);
  const adapter = provided[0].value;
  assert.ok(adapter instanceof ServerAdapter);
  assert.equal(Object.getPrototypeOf(adapter), ServerAdapter.prototype);
  assert.deepEqual([...new Set(accesses.map(String))].sort(), ['disclosureGate', 'get', 'provide'], 'apply must read only the optional sleep lookup through get, the required disclosure gate and provide');
  assert.equal(accesses.includes('featureSwitches'), false);

  const args = { intent: 'wired' };
  adapter.find(args);
  assert.equal(gate.calls.length, 1);
  assert.equal(gate.calls[0].args[0], args);
  assert.equal(gate.calls[0].receiver, gate);
  assert.equal(adapter.sessionEnded({ sourceId: 's', limit: 1 }), sleep.calls.at(-1).result);
  assert.equal(sleep.calls.length, 1);
  assert.deepEqual(sleep.calls[0].args[0], { sourceId: 's', limit: 1, trigger: 'session-end' });
  const status = adapter.status();
  assert.equal(status.disclosure, gate.calls.at(-1).result);
  assert.equal(status.sleep, sleep.calls.at(-1).result);
  assert.equal(gate.calls.at(-1).method, 'status');
  assert.equal(sleep.calls.at(-1).method, 'status');

  const gate2 = makeGate();
  const sleep2 = makeSleep();
  const provided2 = [];
  serverAdapterPlugin.apply({ disclosureGate: gate2, sleepRuntime: sleep2, provide(...args2) { provided2.push(args2); } });
  assert.equal(provided2.length, 1);
  assert.equal(provided2[0][0], 'serverAdapter');
  assert.notEqual(provided2[0][1], adapter);
  assert.ok(provided2[0][1] instanceof ServerAdapter);

  const before = provided2.length;
  const degraded = [];
  serverAdapterPlugin.apply({ disclosureGate: gate2, provide(...args2) { degraded.push(args2); } });
  assert.equal(degraded.length, 1, 'a mount without sleepRuntime still provides the adapter');
  assert.equal(degraded[0][0], 'serverAdapter');
  assert.ok(degraded[0][1] instanceof ServerAdapter);
  assert.deepEqual(degraded[0][1].listTools().map((tool) => tool.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback']);
  assert.deepEqual(degraded[0][1].status().sleep, { status: 'paused', enabled: false, code: 'SERVER_SLEEP_UNAVAILABLE', reason: 'sleepRuntime is unavailable' });
  assert.throws(() => degraded[0][1].runSleep({}), isServerAdapterError('SERVER_SLEEP_UNAVAILABLE'));
  assert.throws(() => serverAdapterPlugin.apply({ sleepRuntime: sleep2, provide(...args2) { provided2.push(args2); } }), isServerAdapterError('SERVER_INVALID'));
  assert.throws(() => serverAdapterPlugin.apply({ provide(...args2) { provided2.push(args2); } }), isServerAdapterError('SERVER_INVALID'));
  assert.equal(provided2.length, before, 'a failed mount must not provide a half-built service');
});

// [REGRESSION] two observations were hardened by the owner after this file's first report and are now
// asserted above: non-plain sessionEnded inputs raise SERVER_INVALID instead of bypassing the trigger
// force, and tool names whose String() coercion throws become SERVER_TOOL_UNKNOWN ([unprintable]).
// Remaining observations only (outside the documented contract, deliberately not asserted as failures):
// - new ServerAdapter() and new ServerAdapter(null) raise a TypeError from parameter destructuring,
//   not ServerAdapterError SERVER_INVALID; new ServerAdapter({}) does raise SERVER_INVALID.
// - listTools() descriptors are fresh mutable copies (the frozen catalogue is internal); callers who
//   expect Object.isFrozen(listTools()[0]) to be true will see false, but mutation never leaks inward.
