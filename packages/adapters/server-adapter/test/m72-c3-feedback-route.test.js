// M7.2c3 server-adapter engram_feedback routing tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerAdapter, SERVER_TOOL_NAMES } from '../src/index.js';

function setup() {
  const calls = [];
  const row = { id: 'feedback-1', nodeId: 'lesson-1', outcome: 'helped', actor: 'tester', note: 'n', createdAt: '2026-12-27T00:00:00.000Z' };
  const gate = {
    status: () => ({ enabled: true }), propose: (i) => i, open: (i) => i, find: (i) => i, read: (i) => i,
    feedback(input) { calls.push(input); return { ...row, ...input }; },
  };
  const adapter = new ServerAdapter({ disclosureGate: gate });
  return { adapter, calls, row };
}

test('engram_feedback delegates to the gate with ref/outcome/note/actor unchanged and returns the gate result identity', () => {
  const s = setup();
  const input = { ref: 'v1.ref.sig', outcome: 'hurt', note: 'real correction', actor: 'explicit-user' };
  const result = s.adapter.callTool('engram_feedback', input);
  assert.deepEqual(s.calls, [input]);
  assert.equal(result.method, undefined);
  assert.equal(result.nodeId, 'lesson-1'); assert.equal(result.outcome, 'hurt'); assert.equal(result.actor, 'explicit-user');
  assert.equal(s.adapter.feedback(input).outcome, 'hurt');
  assert.equal(s.calls.length, 2);
});

test('engram_feedback description documents ExperiencePack routing and is not a growth prerequisite', () => {
  const s = setup();
  const spec = s.adapter.listTools().find((tool) => tool.name === 'engram_feedback');
  assert.ok(spec);
  assert.ok(spec.description.includes('Record usage feedback'));
  assert.ok(spec.description.includes('ExperiencePack.recordOutcome'));
  assert.ok(spec.description.includes('explicit supplement'));
  assert.ok(spec.description.includes('never a growth prerequisite'));
  assert.deepEqual(spec.parameters && Object.keys(spec.parameters), ['ref', 'outcome', 'note', 'actor']);
});

test('no new server tools are added and feedback remains a legacy shim name', () => {
  const s = setup();
  assert.deepEqual([...SERVER_TOOL_NAMES], ['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep', 'engram_remember', 'engram_correct', 'engram_forget']);
  assert.equal(SERVER_TOOL_NAMES.includes('engram_weaken'), false);
  assert.equal(SERVER_TOOL_NAMES.includes('experience_metrics'), false);
  assert.deepEqual(s.adapter.listTools().map((tool) => tool.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback']);
});

test('adapter never writes governance or growth directly: only the injected gate is invoked', () => {
  const s = setup();
  const input = { ref: 'r', outcome: 'helped' };
  s.adapter.callTool('engram_feedback', input);
  assert.equal(s.calls.length, 1);
  assert.equal(typeof s.adapter.recordOutcome, 'undefined');
  assert.equal(typeof s.adapter.applyGrowth, 'undefined');
  assert.equal(typeof s.adapter.governance, 'undefined');
  assert.equal(typeof s.adapter.experiencePack, 'undefined');
  assert.equal(Object.keys(input).length, 2, 'input is not mutated or enriched by the adapter');
});

test('explicit feedback is optional: adapter reports unavailable sleep/organize independently and zero feedback calls are not required', () => {
  const s = setup();
  assert.equal(s.adapter.status().disclosure.enabled, true);
  assert.equal(s.adapter.status().sleep.code, 'SERVER_SLEEP_UNAVAILABLE');
  assert.equal(s.calls.length, 0, 'status never calls feedback or growth');
  assert.equal(s.adapter.callTool('engram_feedback', { ref: 'r', outcome: 'helped' }).nodeId, 'lesson-1');
});
