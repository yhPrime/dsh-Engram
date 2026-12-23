import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreStepHandler, lastUserMessage, textOfContent, DISCLOSURE_SOURCE_KIND } from '../host-hooks.js';

function user(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function factory(calls) { return (input) => { calls.push(input); return { id: 'injected-' + calls.length, ...input }; }; }
function adapterWith(result) { const calls = []; return { calls, propose(q) { calls.push(q); if (result instanceof Error) throw result; return typeof result === 'function' ? result(q) : result; } }; }

test('T0, missing user, reject and non-user sources leave the decision untouched without proposing', async () => {
  let proposed = 0; const adapter = { propose() { proposed += 1; return { injected: true, messages: [{ content: 'x' }] }; } };
  const h = createPreStepHandler({ getAdapter: async () => adapter, createUserMessage: factory([]) });
  const base = { kind: 'continue', messages: [], extraField: 1 }; let nextCalled = false;
  const out = await h({ agent: {}, messages: [] }, async () => { nextCalled = true; return base; });
  assert.equal(out, base); assert.equal(nextCalled, true);
  const reject = { kind: 'reject', reason: 'stop' }; const a2 = await h({ agent: {}, messages: [user('u1', 'q')] }, async () => reject); assert.equal(a2, reject);
  const assistant = { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'q' }] };
  const a3 = await h({ agent: {}, messages: [assistant] }, async () => base); assert.equal(a3, base);
  const empty = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '   ' }] };
  const a4 = await h({ agent: {}, messages: [empty] }, async () => base); assert.equal(a4, base);
  assert.equal(proposed, 0);
});

test('T1 appends one source message per proposal message while preserving the next decision fields', async () => {
  const adapter = adapterWith({ injected: true, messages: [{ role: 'user', channel: 'source', content: 'fixed source text' }, { content: 'second' }] });
  const made = []; const messages = [user('u1', '  query text  ')]; const decision = { kind: 'continue', messages: [...messages], startsRequestSeries: true };
  const h = createPreStepHandler({ getAdapter: async () => adapter, createUserMessage: factory(made) });
  const out = await h({ agent: { id: 'a' }, messages }, async () => decision);
  assert.notEqual(out, decision); assert.equal(out.startsRequestSeries, true); assert.equal(out.messages.length, 3); assert.equal(out.messages[0], messages[0]); assert.deepEqual(adapter.calls, ['query text']);
  assert.equal(made.length, 2); assert.deepEqual(made[0], { content: [{ type: 'text', text: 'fixed source text' }], source: { kind: DISCLOSURE_SOURCE_KIND, form: 'notice', summary: 'Engram disclosure references' } });
  assert.equal(made[1].content[0].text, 'second'); assert.equal(out.messages[1].id, 'injected-1'); assert.equal(out.messages[2].id, 'injected-2'); assert.equal(decision.messages.length, 1);
});

test('same last user message is proposed at most once per agent; a new user message is proposed again', async () => {
  const adapter = adapterWith({ injected: true, messages: [{ content: 'hit' }] }); const h = createPreStepHandler({ getAdapter: async () => adapter, createUserMessage: factory([]) });
  const agent = {}; const m1 = user('u1', 'one'); const m2 = user('u2', 'two'); const decision = (m) => ({ kind: 'continue', messages: [m] });
  assert.equal((await h({ agent, messages: [m1] }, async () => decision(m1))).messages.length, 2);
  const secondDecision = decision(m1); const second = await h({ agent, messages: [m1] }, async () => secondDecision);
  assert.equal(second, secondDecision); assert.equal(second.messages.length, 1);
  await h({ agent, messages: [m2] }, async () => decision(m2)); assert.deepEqual(adapter.calls, ['one', 'two']);
});

test('propose errors and unavailable runtime are swallowed without changing the decision; normal proposal errors do not escape', async () => {
  const logs = []; const logger = { warn: (...args) => logs.push(args) }; const err = new Error('boom'); const bad = adapterWith(err);
  const h = createPreStepHandler({ getAdapter: async () => bad, createUserMessage: factory([]), logger });
  const decision = { kind: 'continue', messages: [user('u1','x')] }; const out = await h({ agent: {}, messages: decision.messages }, async () => decision);
  assert.equal(out, decision); assert.equal(bad.calls.length, 1); assert.equal(logs.length, 1); assert.equal(logs[0][1], err);
  const h2 = createPreStepHandler({ getAdapter: async () => null, createUserMessage: factory([]) }); const d2 = { kind: 'continue', messages: decision.messages };
  assert.equal(await h2({ messages: decision.messages }, async () => d2), d2);
});

test('text extraction only joins text blocks and lastUserMessage ignores empty strings and injection sources', () => {
  assert.equal(textOfContent('a'), 'a'); assert.equal(textOfContent([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb'); assert.equal(textOfContent(null), '');
  const injected = { role: 'user', source: { kind: 'engram-disclosure' }, content: [{ type: 'text', text: 'auto' }] };
  const real = user('u', 'question'); assert.equal(lastUserMessage([real, injected]), real); assert.equal(lastUserMessage([injected]), undefined);
});
