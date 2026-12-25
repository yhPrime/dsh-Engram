// M6-3 S2: audited reads consume host context out of band; model args and other tools do not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerAdapter } from '../src/server-adapter.js';

const input = Object.freeze({ ref: 'v1.test.signature', full: true });
const audit = Object.freeze({ sessionId: 'host-session', turnId: '7', contextEpoch: 'dsh-session-v1' });

function fixture() {
  const calls = [];
  const record = (name) => (...args) => { calls.push([name, ...args]); return { ok: name, argc: args.length }; };
  const disclosureGate = { status: record('status'), propose: record('propose'), open: record('open'), find: record('find'), read: record('read'), feedback: record('feedback') };
  const sleepRuntime = { status: record('sleep.status'), run: record('sleep.run') };
  const adapter = new ServerAdapter({ disclosureGate, sleepRuntime });
  return { adapter, calls };
}

test('S2 direct read/callTool: only engram_read receives the optional third host argument; omitted keeps exact legacy calls', () => {
  const { adapter, calls } = fixture();
  assert.equal(adapter.read(input, audit).argc, 2);
  assert.deepEqual(calls.pop(), ['read', input, audit]);
  assert.equal(adapter.read(input).argc, 1);
  assert.deepEqual(calls.pop(), ['read', input]);
  assert.equal(adapter.callTool('engram_read', input, audit).argc, 2);
  assert.deepEqual(calls.pop(), ['read', input, audit]);
  assert.equal(adapter.callTool('engram_read', input).argc, 1);
  assert.deepEqual(calls.pop(), ['read', input]);
  for (const name of ['engram_find', 'engram_open', 'engram_feedback']) {
    assert.equal(adapter.callTool(name, input, audit).argc, 1, name + ' ignores host audit context');
    const nameOnly = calls.pop(); assert.equal(nameOnly[0], name.slice('engram_'.length)); assert.equal(nameOnly.length, 2); assert.equal(nameOnly[1], input);
  }
  assert.equal(adapter.callTool('engram_sleep', { trigger: 'manual' }, audit).argc, 1);
  const sleepCall = calls.pop(); assert.equal(sleepCall[0], 'sleep.run'); assert.deepEqual(sleepCall[1], { trigger: 'manual' }); assert.equal(Object.hasOwn(sleepCall[1], 'auditContext'), false);
});

test('S2 buildToolDefinitions forwards DSH exec only to an overridable callTool; no-exec keeps two-argument legacy invocation', () => {
  const { adapter } = fixture();
  const seen = [];
  adapter.callTool = function (...args) { seen.push(args); return args[0]; };
  const defs = Object.fromEntries(adapter.buildToolDefinitions((spec) => spec).map((def) => [def.name, def]));
  const exec = Object.freeze({ agent: Object.freeze({ id: 'dsh-agent' }), signal: { aborted: false } });
  assert.equal(defs.engram_read.execute(input, exec), 'engram_read');
  assert.deepEqual(seen.pop(), ['engram_read', input, exec]);
  assert.equal(defs.engram_find.execute({ intent: 'q' }, exec), 'engram_find');
  assert.deepEqual(seen.pop(), ['engram_find', { intent: 'q' }, exec]);
  assert.equal(defs.engram_read.execute(input), 'engram_read');
  assert.deepEqual(seen.pop(), ['engram_read', input]);
});

test('S2 model-supplied audit-like fields remain ordinary invalid tool args; host context is never merged into args', () => {
  const { adapter, calls } = fixture();
  const spoof = { ...audit };
  const modelArgs = { ...input, auditContext: spoof, sessionId: 'attacker', turnId: '999' };
  adapter.callTool('engram_read', modelArgs, audit);
  const call = calls.pop(); assert.equal(call[0], 'read'); assert.equal(call[1], modelArgs); assert.equal(call[1].auditContext, spoof); assert.equal(call[2], audit);
  assert.notEqual(call[1], call[2]); assert.equal(Object.hasOwn(call[2], 'auditContext'), false);
  assert.equal(Object.hasOwn(audit, 'ref'), false);
  assert.equal(Object.hasOwn(input, 'sessionId'), false);
});
