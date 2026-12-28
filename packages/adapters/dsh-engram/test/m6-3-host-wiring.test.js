// M6-3 S1-S3: semanticCard-only pre-step, out-of-band exec.agent read accounting and lifecycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { createHostPlugin } from '../host-plugin-core.js';
import { createPreStepHandler } from '../host-hooks.js';

function user(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function makeFactory() {
  const made = [];
  const createUserMessage = (input) => { const message = { id: 'dsh-msg-' + String(made.length + 1).padStart(3, '0'), role: 'user', ...input }; made.push(message); return message; };
  return { made, createUserMessage };
}

test('S1 strict guard: every non-ok/injected:false/empty/malformed card leaves next decision untouched and never binds or appends', async () => {
  const guards = [
    { status: 'abstain', injected: true, cardId: 'poison-card-abstain', messages: [{ content: 'poison' }] },
    { status: 'empty', injected: true, cardId: 'poison-card-empty', messages: [{ content: 'poison' }] },
    { status: 'suppressed', injected: true, cardId: 'poison-card-suppressed', messages: [{ content: 'poison' }], code: 'DISCLOSURE_BUDGET_EXCEEDED' },
    { status: 'paused', injected: true, cardId: 'poison-card-paused', messages: [{ content: 'poison' }] },
    { status: 'unavailable', injected: true, cardId: 'poison-card-unavailable', messages: [{ content: 'poison' }] },
    { status: 'ok', injected: false, cardId: 'poison-card-not-injected', messages: [{ content: 'poison' }] },
    { status: 'ok', injected: true, messages: [] },
    { status: 'ok', injected: true, messages: [{ content: 'poison' }], cardId: null },
  ];
  for (const [index, card] of guards.entries()) {
    const trace = []; const runtime = { services: {
      indexEngine: { semanticObserve(event) { trace.push(['observe', event]); return { accepted: true }; } },
      disclosureGate: {
        semanticCard() { trace.push(['card']); return card; },
        bindSemanticCardMessages() { trace.push(['bind']); return true; },
      },
    } };
    const made = []; const agent = { id: 'guard-agent-' + index }; const message = user('guard-u-' + index, 'guard query ' + index);
    const decision = { kind: 'continue', messages: [message], untouched: index };
    const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: (input) => { made.push(input); return { id: 'never-' + made.length, ...input }; } });
    const out = await h({ agent, turn: 1, messages: [message] }, async () => decision);
    assert.equal(out, decision, 'card case ' + index + ' returns original decision'); assert.equal(made.length, 0, 'card case ' + index + ' creates no message');
    assert.deepEqual(trace.map((entry) => entry[0]), ['observe', 'card'], 'card case ' + index + ' never binds');
  }
  for (const [label, observed, card] of [['observe rejected', { accepted: false }, { status: 'ok', injected: true, cardId: 'c', messages: [{ content: 'poison' }] }], ['null card', { accepted: true }, null]]) {
    const trace = []; const runtime = { services: {
      indexEngine: { semanticObserve() { trace.push('observe'); return observed; } },
      disclosureGate: { semanticCard() { trace.push('card'); return card; }, bindSemanticCardMessages() { trace.push('bind'); return true; } },
    } };
    const made = []; const message = user('guard-special', 'x'); const decision = { kind: 'continue', messages: [message] };
    const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: (input) => { made.push(input); return { id: 'never', ...input }; } });
    assert.equal(await h({ agent: { id: 'special' }, turn: 1, messages: [message] }, async () => decision), decision, label);
    assert.equal(made.length, 0, label); assert.equal(trace.includes('bind'), false, label); if (label === 'observe rejected') assert.equal(trace.includes('card'), false, 'card is not consulted after rejected observation');
  }
});

test('S1 binding failure/throw/non-string ids fail closed without poisoning a retry', async () => {
  for (const label of ['bind false', 'bind throws', 'throw card']) {
    const logs = []; const made = []; const msg = user('retry-' + label, 'retry query ' + label); const agent = { id: 'retry-' + label }; let fail = true;
    const trace = []; const runtime = { services: {
      indexEngine: { semanticObserve() { trace.push('observe'); return { accepted: true }; } },
      disclosureGate: {
        semanticCard() { trace.push('card'); if (label === 'throw card' && fail) throw new Error('card boom'); return { status: 'ok', injected: true, cardId: 'card-retry', messages: [{ content: 'hit' }] }; },
        bindSemanticCardMessages(id, ids) { trace.push(['bind', id, ids]); if (label === 'bind throws' && fail) throw new Error('bind boom'); return label === 'bind false' && fail ? false : true; },
      },
    } };
    runtime.services.featureSwitches = { isEnabled: (id) => id === 'diagnostics.injection' };
    const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: (input) => { made.push(input); return { id: 'retry-injected-' + made.length, ...input }; }, logger: { warn: (...args) => logs.push(args) } });
    const d = () => ({ kind: 'continue', messages: [msg] });
    assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 1, label + ' no append');
    assert.equal(made.length, label === 'throw card' ? 0 : 1, label + ' factory called only after ok+injected'); assert.equal(logs.length, 2, label + ' logs the diagnostic plus the warning when diagnostics.injection is on'); fail = false;
    assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 2, label + ' not marked, retry injects');
    assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 1, label + ' marked only after success');
  }
  const msg = user('missing-id', 'missing id'); const decision = { kind: 'continue', messages: [msg] }; const trace = [];
  const runtime = { services: {
    indexEngine: { semanticObserve: () => ({ accepted: true }) },
    disclosureGate: { semanticCard: () => ({ status: 'ok', injected: true, cardId: 'c-noid', messages: [{ content: 'hit' }] }), bindSemanticCardMessages(id, ids) { trace.push(ids); return ids.every((x) => typeof x === 'string'); } },
  } };
  const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: (input) => input, logger: { warn() {} } });
  assert.equal(await h({ agent: { id: 'noid' }, turn: 1, messages: [msg] }, async () => decision), decision);
  assert.deepEqual(trace, [[undefined]]);
});

test('S1 audit cache uses frozen host identity on every non-reject pre-step, including empty claimed batch; invalid identity never creates a shared scope', async () => {
  const contexts = new WeakMap(); const msg = user('cache-u', 'cache query'); let calls = 0;
  const runtime = { services: { indexEngine: { semanticObserve() { calls += 1; return { accepted: false }; } }, disclosureGate: { semanticCard() { throw new Error('must not be called when observation is not accepted'); } } } };
  const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: (input) => ({ id: 'never', ...input }), auditContexts: contexts });
  for (const [agent, turn] of [[{}, 1], [{}, 1], [{ id: '   ' }, 1], [{ id: 'bad\nid' }, 1], [{ id: 'bad-turn' }, undefined], [{ id: 'bad-turn' }, -1], [{ id: 'bad-turn' }, '1'], [{ id: 'bad-turn' }, 1.5]]) {
    const d = { kind: 'continue', messages: [msg] }; assert.equal(await h({ agent, turn, messages: [msg] }, async () => d), d); assert.equal(contexts.has(agent), false); assert.equal(calls, 0);
  }
  const agent = { id: 'valid-agent' }; const d = { kind: 'continue', messages: [msg] };
  assert.equal((await h({ agent, turn: 0, messages: [msg] }, async () => d)).messages.length, 1);
  const first = contexts.get(agent); assert.deepEqual(first, { sessionId: 'valid-agent', turnId: '0', contextEpoch: 'dsh-compaction-v1:0' }); assert.equal(Object.isFrozen(first), true);
  const toolStep = { kind: 'continue', messages: [] }; assert.equal(await h({ agent, turn: 3, messages: [] }, async () => toolStep), toolStep);
  const next = contexts.get(agent); assert.deepEqual(next, { sessionId: 'valid-agent', turnId: '3', contextEpoch: 'dsh-compaction-v1:0' }); assert.equal(calls, 1, 'empty tool-continuation only refreshes context');
  const reject = { kind: 'reject' }; assert.equal(await h({ agent, turn: 9, messages: [msg] }, async () => reject), reject); assert.equal(contexts.get(agent), next, 'reject cannot refresh context');
});

const MEMORY = 'Hyperion launch protocol requires the brass telescope';
const QUERY = 'Hyperion launch protocol';
const AUDIT_EPOCH = 'dsh-compaction-v1:0';
async function bootHost(t, { mainLoopPredicate = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m63-host-'));
  const seed = await createEngramRuntime({ dataRoot: root });
  try {
    const n = seed.services.memoryPack.capture({ text: MEMORY });
    seed.services.memoryPack.promote({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' });
    await seed.services.indexEngine.rebuild();
  } finally { await seed.dispose(); }
  const effects = []; const tools = []; const handlers = new Map(); const warnings = []; const made = makeFactory();
  let runtime = null; let disposed = false;
  const ctx = {
    effect(fn) { effects.push(fn()); return () => {}; }, tools: { register(def) { tools.push(def); return () => {}; } },
    skills: { registerProvider() { return () => {}; } },
    on(event, handler) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(handler); return () => {}; },
    inject() {}, logger: { error(...args) { warnings.push(['error', ...args]); }, warn(...args) { warnings.push(['warn', ...args]); } },
  };
  const plugin = createHostPlugin({
    defineTool: (spec) => spec, createUserMessage: made.createUserMessage, isAgentLoopRequest: mainLoopPredicate,
    createRuntime: async (options) => { runtime = await createEngramRuntime(options); return runtime; },
  });
  plugin.apply(ctx, { dataRoot: root, autoSleep: false });
  t.after(async () => {
    if (!disposed) { try { await effects[0]?.(); } catch {} }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch {}
  });
  const preStep = handlers.get('agent/pre-step')[0];
  return { root, runtime: () => runtime, preStep, defs: () => Object.fromEntries(tools.map((tool) => [tool.name, tool])), handlers, made, warnings, dispose: async () => { if (!disposed) { disposed = true; await effects[0]?.(); } } };
}
function ctxFor(sessionId, turnId = '1', contextEpoch = AUDIT_EPOCH) { return { sessionId, turnId, contextEpoch }; }

test('S1 real runtime: pre-step observes real user then semanticCard injects; repeats/irrelevant prompts add no cards or charges', async (t) => {
  const host = await bootHost(t); const agent = { id: 'm63-agent-main' }; const msg = user('real-u1', QUERY);
  const decision = { kind: 'continue', messages: [msg], startsRequestSeries: true };
  const out = await host.preStep({ agent, turn: 1, messages: [msg] }, async () => decision);
  assert.notEqual(out, decision); assert.equal(out.startsRequestSeries, true); assert.equal(out.messages.length, 2); assert.equal(out.messages[0], msg); assert.equal(decision.messages.length, 1);
  assert.equal(host.made.made.length, 1); const injected = host.made.made[0]; assert.equal(out.messages[1], injected); assert.equal(injected.role, 'user'); assert.equal(injected.source.kind, 'engram-disclosure'); assert.match(injected.content[0].text, /Engram retrieval references are available/); assert.match(injected.content[0].text, /v1\./); assert.deepEqual(host.warnings, []);
  const rt = host.runtime(); const audit = ctxFor('m63-agent-main');
  assert.deepEqual({ ...rt.services.disclosureGate.semanticLifecycleStatus() }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 0, adoptedCards: 0, deliveredMessages: 0, adoptedMessages: 0 });
  const budget = rt.services.disclosureGate.budgetStatus(audit); assert.equal(budget.auto.cardsThisTurn, 1); assert.ok(budget.auto.tokensRetained > 0); assert.ok(budget.auto.observedMaterials >= 1);
  const retry = { kind: 'continue', messages: [msg] }; assert.equal(await host.preStep({ agent, turn: 1, messages: [msg] }, async () => retry), retry); assert.equal(host.made.made.length, 1);
  const other = user('real-u2', 'Tell me a harmless joke about penguins and glaciers.'); const otherDecision = { kind: 'continue', messages: [other] };
  assert.equal(await host.preStep({ agent, turn: 2, messages: [other] }, async () => otherDecision), otherDecision); assert.equal(host.made.made.length, 1);
  assert.deepEqual(rt.services.disclosureGate.budgetStatus(audit), budget, 'dedupe and irrelevant prompt add no charge');
  assert.deepEqual({ ...rt.services.disclosureGate.semanticLifecycleStatus() }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 0, adoptedCards: 0, deliveredMessages: 0, adoptedMessages: 0 });
  const sentinel = { streamSentinel: true }; let nextCalls = 0; const llm = host.handlers.get('llm/stream'); assert.equal(llm.length, 1);
  assert.equal(llm[0]({ mainLoopMarker: true, messages: [injected] }, () => { nextCalls += 1; return sentinel; }), sentinel); assert.equal(nextCalls, 1);
  assert.equal(rt.services.disclosureGate.semanticLifecycleStatus(audit).adoptedMessages, 0, 'without installed isAgentLoopRequest no adoption is claimed');
  await host.dispose(); assert.equal(host.warnings.length, 0);
});

test('S2 real runtime: wrapped tool execute charges explicit read only through exec.agent WeakMap; spoof args and missing/foreign agents do not select budget scope', async (t) => {
  const host = await bootHost(t); const agent = { id: 'm63-reader' }; const other = { id: 'm63-foreign' }; const msg = user('reader-u1', QUERY);
  const out = await host.preStep({ agent, turn: 4, messages: [msg] }, async () => ({ kind: 'continue', messages: [msg] }));
  assert.equal(out.messages.length, 2); const ref = out.messages[1].content[0].text.match(/v1\.[^\s]+/)[0];
  const rt = host.runtime(); const gate = rt.services.disclosureGate; const defs = host.defs(); const auditA = ctxFor('m63-reader', '4'); const auditB = ctxFor('m63-foreign', '4');
  assert.equal(gate.budgetStatus(auditA).explicitRead.tokensThisTurn, 0);
  const body = await defs.engram_read.execute({ ref, full: true }, { agent }); assert.equal(body.tier, 3); assert.ok(body.content.includes('brass telescope'));
  const afterFirst = gate.budgetStatus(auditA).explicitRead.tokensThisTurn; assert.ok(afterFirst > 0); assert.equal(gate.budgetStatus(auditB).explicitRead.tokensThisTurn, 0);
  const beforeLegacy = gate.budgetStatus(auditA);
  const legacy = await defs.engram_read.execute({ ref, full: true }); assert.equal(legacy.tier, 3); assert.deepEqual(gate.budgetStatus(auditA), beforeLegacy, 'missing exec.agent stays legacy unaudited');
  const foreign = await defs.engram_read.execute({ ref, full: true }, { agent: other }); assert.equal(foreign.tier, 3); assert.deepEqual(gate.budgetStatus(auditA), beforeLegacy, 'foreign agent never borrows another scope'); assert.equal(gate.budgetStatus(auditB).explicitRead.tokensThisTurn, 0);
  const spoof = { ref, full: true, auditContext: { sessionId: 'attacker', turnId: '99', contextEpoch: 'x' }, sessionId: 'attacker' };
  await assert.rejects(() => defs.engram_read.execute({ ...spoof, auditContext: undefined }, { agent }), (error) => error.code === 'DISCLOSURE_INVALID');
  await assert.rejects(() => defs.engram_read.execute(spoof, { agent }), (error) => error.code === 'DISCLOSURE_INVALID');
  const pureSpoof = { ref, full: true, auditContext: { sessionId: 'attacker', turnId: '99', contextEpoch: 'attacker-epoch' } };
  await assert.rejects(() => defs.engram_read.execute(pureSpoof, { agent: other }), (error) => error.code === 'DISCLOSURE_INVALID');
  assert.equal(gate.budgetStatus(ctxFor('attacker', '99', 'attacker-epoch')).explicitRead.tokensThisTurn, 0, 'model-supplied auditContext is not a budget scope');
  assert.deepEqual(gate.budgetStatus(auditA), beforeLegacy, 'rejected model audit fields neither charge nor change scope'); assert.equal(gate.budgetStatus(auditB).explicitRead.tokensThisTurn, 0);
  let rejection = null; for (let i = 0; i < 300; i += 1) { try { await defs.engram_read.execute({ ref, full: true }, { agent }); } catch (error) { rejection = error; break; } }
  assert.ok(rejection); assert.equal(rejection.code, 'DISCLOSURE_BUDGET_EXCEEDED'); assert.equal(rejection.name, 'DisclosureGateError');
  const exhausted = gate.budgetStatus(auditA); assert.ok(exhausted.explicitRead.tokensThisTurn > 0 && exhausted.explicitRead.tokensThisTurn <= exhausted.limits.explicitReadPerTurn); assert.ok(exhausted.explicitRead.remainingThisTurn < afterFirst);
  await assert.rejects(() => defs.engram_read.execute({ ref, full: true }, { agent }), (error) => error.code === 'DISCLOSURE_BUDGET_EXCEEDED');
  assert.deepEqual(gate.budgetStatus(auditA), exhausted, 'over-budget refusal adds no charge'); assert.equal(gate.semanticLifecycleStatus().preparedCards, 1, 'explicit reads never prepare semantic cards'); assert.equal(host.made.made.length, 1);
  await host.dispose(); assert.deepEqual(host.warnings, []);
});

test('S3 real runtime observers: delivered exact durable user/message and adopted exact main-loop request only; 50 requests stay one card and budgets never refund', async (t) => {
  const mainLoop = (options) => options && options.mainLoopMarker === true;
  const host = await bootHost(t, { mainLoopPredicate: mainLoop }); const agent = { id: 'm63-lifecycle-agent' }; const msg = user('lifecycle-u1', QUERY);
  const out = await host.preStep({ agent, turn: 2, messages: [msg] }, async () => ({ kind: 'continue', messages: [msg] })); assert.equal(out.messages.length, 2);
  const injected = host.made.made[0]; const rt = host.runtime(); const gate = rt.services.disclosureGate; const audit = ctxFor('m63-lifecycle-agent', '2'); const budget = gate.budgetStatus(audit);
  const emit = (event, ...args) => { let result; for (const handler of host.handlers.get(event) ?? []) result = handler(...args); return result; };
  const zero = { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 0, adoptedCards: 0, deliveredMessages: 0, adoptedMessages: 0 };
  assert.deepEqual({ ...gate.semanticLifecycleStatus(audit) }, zero);
  emit('session/event', { id: 's' }, { type: 'assistant/message', data: injected });
  emit('session/event', { id: 's' }, { type: 'user/message', data: { ...injected, id: 'not-our-id' } });
  emit('session/event', { id: 's' }, { type: 'user/message', data: { ...injected, source: { kind: 'user' } } });
  emit('session/event', { id: 's' }, { type: 'user/message', data: { ...injected, role: 'assistant' } });
  assert.deepEqual({ ...gate.semanticLifecycleStatus(audit) }, zero, 'wrong event/id/source/role does not deliver'); assert.deepEqual(gate.budgetStatus(audit), budget);
  emit('session/event', { id: 's' }, { type: 'user/message', data: injected });
  emit('session/event', { id: 's' }, { type: 'user/message', data: injected });
  assert.deepEqual({ ...gate.semanticLifecycleStatus(audit) }, { ...zero, deliveredCards: 1, deliveredMessages: 1 }); assert.deepEqual(gate.budgetStatus(audit), budget);
  const sentinel = { streamSentinel: true }; let nextCalls = 0; const next = () => { nextCalls += 1; return sentinel; };
  emit('llm/stream', { mainLoopMarker: false, messages: [injected] }, next);
  emit('llm/stream', { mainLoopMarker: true, messages: [{ ...injected, id: 'not-our-id' }] }, next);
  emit('llm/stream', { mainLoopMarker: true, messages: [{ role: 'user', content: injected.content }] }, next);
  assert.equal(nextCalls, 3); assert.deepEqual({ ...gate.semanticLifecycleStatus(audit) }, { ...zero, deliveredCards: 1, deliveredMessages: 1 }, 'auxiliary/wrong-id/text-only requests are not adopted'); assert.deepEqual(gate.budgetStatus(audit), budget);
  const mainRequest = { mainLoopMarker: true, messages: [msg, injected] };
  assert.equal(emit('llm/stream', mainRequest, next), sentinel);
  assert.equal(nextCalls, 4); assert.deepEqual({ ...gate.semanticLifecycleStatus(audit) }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 1, adoptedCards: 1, deliveredMessages: 1, adoptedMessages: 1 });
  assert.deepEqual(gate.budgetStatus(audit), budget, 'delivery/adoption never refunds, recharges or alters retained/observed');
  for (let step = 0; step < 50; step += 1) emit('llm/stream', { mainLoopMarker: true, messages: [msg, injected] }, next);
  assert.equal(nextCalls, 54, 'all 50 main-loop streams remain transparent'); assert.deepEqual({ ...gate.semanticLifecycleStatus(audit) }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 1, adoptedCards: 1, deliveredMessages: 1, adoptedMessages: 1 });
  assert.deepEqual(gate.budgetStatus(audit), budget, '50 requests retain exactly the original prepared charge'); assert.equal(gate.semanticCard(audit).status, 'suppressed'); assert.deepEqual(gate.budgetStatus(audit), budget);
  assert.equal(gate.semanticLifecycleStatus().preparedCards, 1); assert.equal(budget.auto.cardsThisTurn, 1); assert.ok(budget.auto.tokensRetained > 0);
  await host.dispose(); assert.deepEqual(host.warnings, []);
});
