import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerAdapter, ServerAdapterError, SERVER_TOOL_NAMES, serverAdapterPlugin, SERVER_ADAPTER_SERVICE } from '../src/index.js';

function makeGate() {
  const calls = []; const gate = { calls };
  for (const name of ['propose','open','find','read','feedback']) gate[name] = (input) => { const result = { method: name, args: input }; calls.push({ method: name, input }); if (input && input.__throw) throw input.__throw; return result; };
  gate.status = () => ({ tier: 0, enabled: true });
  return gate;
}
function makeSleep() { const calls=[]; return { calls, status: () => ({ enabled: true, sourceConfigured: true }), run: (input) => ({ run: 'ok', input, calls }) }; }
const ARGS = Object.freeze({ marker: 1 });
function cErr(code) { return (error) => error instanceof ServerAdapterError && error.code === code; }
const ORGANIZE_PAUSED = { status: 'paused', enabled: false, available: false, code: 'SERVER_ORGANIZE_UNAVAILABLE', reason: 'autoProduction, graphOrganize and memoryPack are required' };

test('status combines only read snapshots; all disclosure methods delegate input/result references unchanged', () => {
  const gate = makeGate(); const sleep = makeSleep(); const a = new ServerAdapter({ disclosureGate: gate, sleepRuntime: sleep });
  assert.deepEqual(a.status(), { disclosure: { tier: 0, enabled: true }, sleep: { enabled: true, sourceConfigured: true }, organize: ORGANIZE_PAUSED });
  for (const m of ['propose','open','find','read','feedback']) { const args = { [m]: true }; const out = a[m](args); assert.equal(out.method, m); assert.equal(out.args, args); assert.equal(gate.calls.at(-1).input, args); }
  const err = new Error('gate-level'); assert.throws(() => a.feedback({ __throw: err }), (e) => e === err);
  assert.equal(a.callTool('engram_find', { intent: 'q' }).method, 'find'); assert.equal(a.callTool('engram_open', { ref: 'r' }).method, 'open'); assert.equal(a.callTool('engram_read', { ref: 'r', full: true }).method, 'read'); assert.equal(a.callTool('engram_feedback', { ref: 'r', outcome: 'helped' }).method, 'feedback');
});

test('sleep defaults to manual without mutating input; sessionEnded forces session-end and keeps other fields', () => {
  const a = new ServerAdapter({ disclosureGate: makeGate(), sleepRuntime: makeSleep() });
  const input = { sourceId: 's', limit: 2 }; const out = a.runSleep(input);
  assert.deepEqual(out.input, { sourceId: 's', limit: 2, trigger: 'manual' }); assert.deepEqual(input, { sourceId: 's', limit: 2 });
  assert.equal(a.runSleep().input.trigger, 'manual');
  const ended = a.sessionEnded({ sourceId: 's', trigger: 'manual', limit: 4 }); assert.deepEqual(ended.input, { sourceId: 's', trigger: 'session-end', limit: 4 });
  assert.equal(a.callTool('engram_sleep', { trigger: 'session-end' }).input.trigger, 'session-end');
  assert.equal(a.callTool('engram_sleep', {}).input.trigger, 'manual');
  assert.deepEqual(a.runSleep(null).input, null);
});

test('tool catalog is exact, fresh, copy-safe and map-based against prototype names', () => {
  const a = new ServerAdapter({ disclosureGate: makeGate(), sleepRuntime: makeSleep() });
  assert.deepEqual([...SERVER_TOOL_NAMES], ['engram_find','engram_open','engram_read','engram_feedback','engram_sleep','engram_remember','engram_correct','engram_forget']);
  const tools = a.listTools(); assert.deepEqual(tools.map((t) => t.name), [...SERVER_TOOL_NAMES].slice(0, 5));
  assert.deepEqual(tools.map((t) => t.name), ['engram_find','engram_open','engram_read','engram_feedback','engram_sleep']);
  assert.deepEqual(Object.keys(tools[2].parameters), ['ref','full','sections','file']); assert.equal(tools[0].parameters.intent.required, true);
  tools[0].description = 'hacked'; tools[0].parameters.intent.type = 'number'; const again = a.listTools(); assert.notEqual(again[0].description, 'hacked'); assert.equal(again[0].parameters.intent.type, 'string');
  for (const name of ['nope','__proto__','constructor','toString','hasOwnProperty','engram_find ']) assert.throws(() => a.callTool(name, {}), cErr('SERVER_TOOL_UNKNOWN'));
  assert.throws(() => a.callTool({}, {}), cErr('SERVER_TOOL_UNKNOWN'));
});

test('buildToolDefinitions passes five specs to the host defineTool and execute calls the same callTool operations', async () => {
  const gate = makeGate(); const sleep = makeSleep(); const a = new ServerAdapter({ disclosureGate: gate, sleepRuntime: sleep });
  const seen = []; const defineTool = (spec) => { seen.push(spec); return { ...spec, isDefined: true }; };
  const defs = a.buildToolDefinitions(defineTool); assert.equal(defs.length, 5); assert.equal(seen.length, 5); assert.ok(defs.every((d) => d.isDefined));
  assert.deepEqual(seen.map((d) => d.name), [...SERVER_TOOL_NAMES].slice(0, 5));
  for (const d of seen) { assert.equal(typeof d.execute, 'function'); assert.equal(typeof d.output.render, 'function'); assert.deepEqual(d.output.schema, { type: 'object', additionalProperties: true }); assert.deepEqual(d.output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }]); }
  const findDef = defs.find((d) => d.name === 'engram_find'); const got = await findDef.execute({ intent: 'where' }, {}); assert.equal(got.method, 'find');
  const sleepDef = defs.find((d) => d.name === 'engram_sleep'); assert.equal((await sleepDef.execute({ trigger: 'session-end' }, {})).input.trigger, 'session-end');
  assert.throws(() => a.buildToolDefinitions(null), cErr('SERVER_INVALID')); assert.throws(() => a.buildToolDefinitions('x'), cErr('SERVER_INVALID'));
  assert.throws(() => new ServerAdapter({ disclosureGate: makeGate(), sleepRuntime: {} }), cErr('SERVER_INVALID')); assert.throws(() => new ServerAdapter({ sleepRuntime: makeSleep() }), cErr('SERVER_INVALID'));
  assert.equal(serverAdapterPlugin.name, 'server-adapter'); assert.equal(serverAdapterPlugin.inject.includes('disclosureGate'), true); assert.equal(SERVER_ADAPTER_SERVICE, 'serverAdapter');
});

test('without sleepRuntime the adapter stays available for recall with four tools and an explicit paused sleep status', () => {
  const gate = makeGate();
  const a = new ServerAdapter({ disclosureGate: gate });
  assert.deepEqual(a.status(), {
    disclosure: { tier: 0, enabled: true },
    sleep: { status: 'paused', enabled: false, code: 'SERVER_SLEEP_UNAVAILABLE', reason: 'sleepRuntime is unavailable' },
    organize: ORGANIZE_PAUSED,
  });
  assert.deepEqual(a.listTools().map((tool) => tool.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback']);
  assert.equal(a.listTools().some((tool) => tool.name === 'engram_sleep'), false);
  const seen = [];
  const defs = a.buildToolDefinitions((spec) => { seen.push(spec); return spec; });
  assert.equal(defs.length, 4);
  assert.deepEqual(seen.map((spec) => spec.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback']);
  assert.equal(defs.find((def) => def.name === 'engram_sleep'), undefined);
  assert.equal(a.callTool('engram_find', { intent: 'q' }).method, 'find');
  assert.equal(a.feedback({ ref: 'r', outcome: 'helped' }).method, 'feedback');
  const unavailable = (error) => error instanceof ServerAdapterError && error.code === 'SERVER_SLEEP_UNAVAILABLE';
  assert.throws(() => a.runSleep({}), unavailable);
  assert.throws(() => a.runSleep(), unavailable);
  assert.throws(() => a.runSleep('not-an-object'), unavailable);
  assert.throws(() => a.sessionEnded({ sourceId: 's' }), unavailable);
  assert.throws(() => a.callTool('engram_sleep', {}), unavailable);
  assert.throws(() => a.callTool('engram_sleep', { trigger: 'session-end' }), unavailable);
  assert.throws(() => a.sessionEnded('not-an-object'), cErr('SERVER_INVALID'));
  assert.equal(gate.calls.length, 2, 'only recall/feedback delegation reached the disclosure gate');
  assert.equal(new ServerAdapter({ disclosureGate: gate, sleepRuntime: null }).listTools().length, 4, 'explicit null is the same as absent');
  const shim = Object.create(ServerAdapter.prototype);
  assert.equal(ServerAdapter.prototype.buildToolDefinitions.call(shim, (spec) => spec).length, 5, 'a prototype-only host shim keeps the full descriptor surface until a concrete adapter exists');
});

test('prototype-only lazy tool definitions honor explicit sleep and organize capabilities', () => {
  const shim = Object.create(ServerAdapter.prototype);
  const base = ['engram_find', 'engram_open', 'engram_read', 'engram_feedback'];
  const maintenance = ['engram_remember', 'engram_correct', 'engram_forget'];
  const names = (capabilities) => (capabilities === undefined
    ? ServerAdapter.prototype.buildToolDefinitions.call(shim, (spec) => spec)
    : ServerAdapter.prototype.buildToolDefinitions.call(shim, (spec) => spec, capabilities)).map((def) => def.name);
  assert.deepEqual(names(), [...base, 'engram_sleep'], 'omitted lazy capabilities preserve the legacy five tools');
  assert.deepEqual(names({ sleep: false, organize: true }), [...base, ...maintenance], 'organize alone exposes seven tools without sleep');
  assert.deepEqual(names({ sleep: true, organize: true }), [...base, 'engram_sleep', ...maintenance], 'sleep plus organize exposes all eight tools');
  assert.deepEqual(names({ sleep: false, organize: false }), base, 'missing optional capabilities expose only recall tools');
  assert.deepEqual(names({ sleep: false }), base, 'maintenance stays hidden when organize is not explicitly declared');
  const concrete = new ServerAdapter({ disclosureGate: makeGate() });
  const concreteNames = concrete.buildToolDefinitions((spec) => spec, { sleep: true, organize: true }).map((def) => def.name);
  assert.deepEqual(concreteNames, base, 'lazy hints cannot override missing capabilities on a concrete adapter');
});
