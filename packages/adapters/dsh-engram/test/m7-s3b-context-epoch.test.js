// M7-S3b: context epoch follows successful, idempotent compaction/end events per host session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { createHostPlugin } from '../host-plugin-core.js';
import {
  createPreStepHandler, createCompactionEpochTracker, DSH_COMPACTION_EPOCH_PREFIX,
} from '../host-hooks.js';

const MEMORY = 'Hyperion launch protocol requires the brass telescope';
const QUERY = 'Hyperion launch protocol';
const AGENT_ID = 'm7-s3b-session';
function user(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function audit(sessionId, epoch, turnId = '1') { return { sessionId, turnId, contextEpoch: DSH_COMPACTION_EPOCH_PREFIX + String(epoch) }; }

test('M7-S3b tracker: only successful end events advance one session count; same id is idempotent and restart resets to zero', () => {
  const tracker = createCompactionEpochTracker();
  const { epochFor } = tracker;
  const own = { id: 's-a' };
  assert.equal(Object.isFrozen(tracker), true);
  assert.equal(tracker.countFor('s-a'), 0);
  assert.equal(epochFor('s-a'), 'dsh-compaction-v1:0');
  for (const event of [
    null, undefined, {}, { type: 'compaction/end' },
    { type: 'compaction/end', data: null },
    { type: 'compaction/end', data: {} },
    { type: 'compaction/end', data: { compactionId: '' } },
    { type: 'compaction/end', data: { compactionId: '   ' } },
    { type: 'compaction/end', data: { compactionId: 42 } },
    { type: 'compaction/start', data: { compactionId: 'wrong-start' } },
    { type: 'compaction/summary', data: { compactionId: 'wrong-summary' } },
    { type: 'compaction/prune', data: { compactionId: 'wrong-prune' } },
    { type: 'compaction/end', data: { compactionId: 'failed-string', error: 'provider failed' } },
    { type: 'compaction/end', data: { compactionId: 'failed-object', error: { message: 'boom' } } },
  ]) assert.equal(tracker.observe(own, event), false, JSON.stringify(event));
  for (const session of [null, undefined, {}, { id: '   ' }]) {
    assert.equal(tracker.observe(session, { type: 'compaction/end', data: { compactionId: 'no-session' } }), false);
  }
  const poison = Object.defineProperty({}, 'id', { get() { throw new Error('poison session'); } });
  assert.equal(tracker.observe(poison, { type: 'compaction/end', data: { compactionId: 'poison' } }), false);
  assert.equal(tracker.countFor('s-a'), 0);
  assert.equal(tracker.observe(own, { type: 'compaction/end', data: { compactionId: 'compact-1' } }), true);
  assert.equal(tracker.countFor('s-a'), 1);
  assert.equal(tracker.epochFor('s-a'), 'dsh-compaction-v1:1');
  assert.equal(tracker.observe(own, { type: 'compaction/end', data: { compactionId: 'compact-1' } }), false);
  assert.equal(tracker.observe(own, { type: 'compaction/end', data: { compactionId: ' compact-1 ' } }), false);
  assert.equal(tracker.observe(own, { type: 'compaction/end', data: { compactionId: 'failed-after-success', error: true } }), false);
  assert.equal(tracker.countFor('s-a'), 1);
  assert.equal(tracker.observe({ id: 's-a-other' }, { type: 'compaction/end', data: { compactionId: 'compact-1' } }), true);
  assert.equal(tracker.countFor('s-a-other'), 1);
  assert.equal(tracker.countFor('s-a'), 1, 'another session never advances the queried session');
  assert.equal(tracker.observe(own, { type: 'compaction/end', data: { compactionId: 'compact-2' } }), true);
  assert.equal(tracker.countFor('s-a'), 2);
  assert.equal(epochFor('s-a'), 'dsh-compaction-v1:2');
  assert.equal(tracker.countFor(''), 0);
  const restarted = createCompactionEpochTracker();
  assert.equal(restarted.countFor('s-a'), 0);
  assert.equal(restarted.epochFor('s-a'), 'dsh-compaction-v1:0');
});

test('M7-S3b pre-step context uses the agent-owned session id with agent.id fallback and the tracked epoch', async () => {
  const tracker = createCompactionEpochTracker();
  assert.equal(tracker.observe({ id: 'owned-session' }, { type: 'compaction/end', data: { compactionId: 'owned-1' } }), true);
  const trace = [];
  const runtime = { services: {
    indexEngine: { semanticObserve(event) { trace.push(['observe', event]); return { accepted: true }; } },
    disclosureGate: {
      semanticCard(ctx) { trace.push(['card', ctx]); return { status: 'ok', injected: true, cardId: 's3b-card', messages: [{ content: 'epoch hit' }] }; },
      bindSemanticCardMessages() { trace.push(['bind']); return true; },
    },
  } };
  const contexts = new WeakMap();
  const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: (input) => ({ id: 's3b-msg-' + trace.length, ...input }), auditContexts: contexts, compactionTracker: tracker });
  const owned = { id: 'agent-handle', session: { id: 'owned-session' } };
  const msg = user('s3b-u1', 'owned query');
  const first = await h({ agent: owned, turn: 4, messages: [msg] }, async () => ({ kind: 'continue', messages: [msg] }));
  assert.equal(first.messages.length, 2);
  assert.deepEqual(contexts.get(owned), { sessionId: 'owned-session', turnId: '4', contextEpoch: 'dsh-compaction-v1:1' });
  assert.equal(Object.isFrozen(contexts.get(owned)), true);
  assert.deepEqual(trace.filter((entry) => entry[0] === 'card').map((entry) => entry[1]), [{ sessionId: 'owned-session', turnId: '4', contextEpoch: 'dsh-compaction-v1:1' }]);
  const fallback = { id: 'fallback-agent', session: { id: '   ' } };
  const msg2 = user('s3b-u2', 'fallback query');
  const second = await h({ agent: fallback, turn: 0, messages: [msg2] }, async () => ({ kind: 'continue', messages: [msg2] }));
  assert.equal(second.messages.length, 2);
  assert.deepEqual(contexts.get(fallback), { sessionId: 'fallback-agent', turnId: '0', contextEpoch: 'dsh-compaction-v1:0' });
  const invalid = { id: 'bad\nagent', session: { id: 'owned-session' } };
  const decision = { kind: 'continue', messages: [msg2] };
  assert.equal(await h({ agent: invalid, turn: 0, messages: [msg2] }, async () => decision), decision);
  assert.equal(contexts.has(invalid), false, 'invalid host agent identity never borrows a session scope');
});

function makeFactory() {
  const made = [];
  const createUserMessage = (input) => { const message = { id: 's3b-injected-' + String(made.length + 1).padStart(2, '0'), role: 'user', ...input }; made.push(message); return message; };
  return { made, createUserMessage };
}

async function bootHost(t, { disclosureConfig } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m7-s3b-epoch-'));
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
    defineTool: (spec) => spec, createUserMessage: made.createUserMessage,
    createRuntime: async (options) => { runtime = await createEngramRuntime(options); return runtime; },
  });
  // The host forwards disclosureConfig only alongside external skill roots (its existing wiring);
  // a non-existent root is enough for this budget fixture without touching any real directory.
  plugin.apply(ctx, {
    dataRoot: root, autoSleep: false,
    ...(disclosureConfig === undefined ? {} : { disclosureConfig, externalSkillRoots: [path.join(root, 'external-empty')] }),
  });
  t.after(async () => {
    if (!disposed) { try { await effects[0]?.(); } catch {} }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch {}
  });
  const preStep = handlers.get('agent/pre-step')[0];
  const emit = (event, ...args) => { let result; for (const handler of handlers.get(event) ?? []) result = handler(...args); return result; };
  return { root, runtime: () => runtime, preStep, emit, handlers, made, warnings, dispose: async () => { if (!disposed) { disposed = true; await effects[0]?.(); } } };
}

test('M7-S3b real runtime: successful compaction/end re-admits the same material in a new epoch and charges only that epoch; duplicate end is idempotent', async (t) => {
  const host = await bootHost(t);
  const agent = { id: AGENT_ID }; const msg = user('epoch-u1', QUERY);
  const firstDecision = { kind: 'continue', messages: [msg] };
  const first = await host.preStep({ agent, turn: 1, messages: [msg] }, async () => firstDecision);
  assert.notEqual(first, firstDecision);
  assert.equal(first.messages.length, 2);
  assert.equal(first.messages[0], msg);
  assert.equal(host.made.made.length, 1);
  const rt = host.runtime(); const gate = rt.services.disclosureGate;
  const before0 = gate.budgetStatus(audit(AGENT_ID, 0));
  assert.equal(before0.auto.cardsThisTurn, 1);
  assert.ok(before0.auto.tokensRetained > 0);
  assert.ok(before0.auto.observedMaterials >= 1);
  const sameEpoch = gate.semanticCard(audit(AGENT_ID, 0));
  assert.equal(sameEpoch.status, 'suppressed');
  assert.equal(sameEpoch.injected, false);
  assert.equal(sameEpoch.reason, 'already_observed');
  assert.deepEqual(gate.budgetStatus(audit(AGENT_ID, 0)), before0, 'already_observed adds no charge');
  const retry = { kind: 'continue', messages: [msg] };
  assert.equal(await host.preStep({ agent, turn: 1, messages: [msg] }, async () => retry), retry, 'same epoch suppresses re-injection');
  assert.equal(host.made.made.length, 1);
  assert.deepEqual(gate.budgetStatus(audit(AGENT_ID, 0)), before0);

  host.emit('session/event', { id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'compact-1', turn: 1 } });
  host.emit('session/event', { id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'compact-1', turn: 1 } });
  const nextDecision = { kind: 'continue', messages: [msg] };
  const next = await host.preStep({ agent, turn: 1, messages: [msg] }, async () => nextDecision);
  assert.notEqual(next, nextDecision, 'a successful compaction starts a new context epoch');
  assert.equal(next.messages.length, 2);
  assert.equal(next.messages[1], host.made.made[1]);
  assert.equal(host.made.made.length, 2);
  assert.equal(host.made.made[1].source.kind, 'engram-disclosure');
  assert.deepEqual(gate.budgetStatus(audit(AGENT_ID, 0)), before0, 'the old epoch ledger is untouched');
  const after1 = gate.budgetStatus(audit(AGENT_ID, 1));
  assert.equal(after1.auto.cardsThisTurn, 1, 'the duplicate compactionId did not skip an epoch');
  assert.ok(after1.auto.tokensRetained > 0);
  assert.ok(after1.auto.observedMaterials >= 1);
  assert.equal(gate.budgetStatus(audit(AGENT_ID, 2)).auto.cardsThisTurn, 0);
  const again = { kind: 'continue', messages: [msg] };
  assert.equal(await host.preStep({ agent, turn: 1, messages: [msg] }, async () => again), again, 'same message is suppressed again inside the new epoch');
  assert.equal(host.made.made.length, 2);
  assert.deepEqual(gate.budgetStatus(audit(AGENT_ID, 1)), after1);
  assert.deepEqual(host.warnings, []);
  await host.dispose();

  // M7.2a3: the old T1 seen shortcut must not skip rule witness reconciliation. This fake gate
  // records that both pre-step rule positions still run after T1 was already seen, and that a
  // successful compaction changes the audit epoch they receive.
  const ruleAuditCalls = [];
  const ruleCheckRuntime = { services: {
    indexEngine: { semanticObserve() { return { accepted: true }; } },
    disclosureGate: {
      semanticCard() { return { status: 'ok', injected: true, cardId: 's3b-t1-card', messages: [{ content: 't1 fixed card' }] }; },
      bindSemanticCardMessages() { return true; },
      resolveRuleRecall(audit, request) { ruleAuditCalls.push({ epoch: audit.contextEpoch, position: request.position, visible: request.visible?.status }); return { messages: [] }; },
    },
  } };
  const ruleTracker = createCompactionEpochTracker();
  const ruleHandler = createPreStepHandler({ getRuntime: async () => ruleCheckRuntime, createUserMessage: (input) => ({ id: 'rule-audit-' + ruleAuditCalls.length, ...input }), compactionTracker: ruleTracker });
  const ruleAgent = { id: 'rule-recheck-agent' }; const ruleMsg = user('rule-recheck-u1', QUERY);
  const firstWithT1 = await ruleHandler({ agent: ruleAgent, turn: 1, messages: [ruleMsg] }, async () => ({ kind: 'continue', messages: [ruleMsg] }));
  assert.equal(firstWithT1.messages.length, 2);
  assert.equal(ruleAuditCalls.length, 2);
  assert.deepEqual(ruleAuditCalls.map((call) => call.position), ['topic-hit', 'this-session']);
  const heldRuleDecision = { kind: 'continue', messages: [ruleMsg] };
  assert.equal(await ruleHandler({ agent: ruleAgent, turn: 1, messages: [ruleMsg] }, async () => heldRuleDecision), heldRuleDecision, 'T1 stays deduplicated');
  assert.equal(ruleAuditCalls.length, 4, 'rule checks run even when the T1 previouslySeen shortcut is active');
  assert.deepEqual(ruleAuditCalls.map((call) => call.visible), ['available', 'available', 'available', 'available']);
  assert.equal(ruleTracker.observe({ id: 'rule-recheck-agent' }, { type: 'compaction/end', data: { compactionId: 'rule-recheck-compaction' } }), true);
  await ruleHandler({ agent: ruleAgent, turn: 2, messages: [ruleMsg] }, async () => ({ kind: 'continue', messages: [ruleMsg] }));
  assert.equal(ruleAuditCalls.length, 6);
  assert.deepEqual(ruleAuditCalls.slice(-2).map((call) => call.epoch), ['dsh-compaction-v1:1', 'dsh-compaction-v1:1']);
});

test('M7-S3b real runtime: missing id, failed compaction, foreign session and malformed sessions do not advance the own epoch', async (t) => {
  const host = await bootHost(t);
  const agent = { id: AGENT_ID }; const msg = user('invalid-u1', QUERY);
  const firstDecision = { kind: 'continue', messages: [msg] };
  const first = await host.preStep({ agent, turn: 1, messages: [msg] }, async () => firstDecision);
  assert.equal(first.messages.length, 2);
  const gate = host.runtime().services.disclosureGate;
  const before0 = gate.budgetStatus(audit(AGENT_ID, 0));
  host.emit('session/event', { id: AGENT_ID }, { type: 'compaction/end', data: {} });
  host.emit('session/event', { id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: '   ' } });
  host.emit('session/event', { id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'failed-1', error: 'provider failed' } });
  host.emit('session/event', { id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'failed-2', error: { message: 'aborted' } } });
  host.emit('session/event', { id: 'foreign-session' }, { type: 'compaction/end', data: { compactionId: 'foreign-1' } });
  host.emit('session/event', {}, { type: 'compaction/end', data: { compactionId: 'no-session' } });
  const poison = Object.defineProperty({}, 'id', { get() { throw new Error('poison'); } });
  assert.doesNotThrow(() => host.emit('session/event', poison, { type: 'compaction/end', data: { compactionId: 'poison' } }));
  const retry = { kind: 'continue', messages: [msg] };
  assert.equal(await host.preStep({ agent, turn: 1, messages: [msg] }, async () => retry), retry, 'own epoch is still 0 and the same message stays suppressed');
  assert.equal(host.made.made.length, 1);
  assert.deepEqual(gate.budgetStatus(audit(AGENT_ID, 0)), before0);
  assert.equal(gate.budgetStatus(audit(AGENT_ID, 1)).auto.cardsThisTurn, 0);
  assert.equal(gate.budgetStatus(audit('foreign-session', 1)).auto.cardsThisTurn, 0, 'the foreign session only received an event, never a card charge');
  assert.deepEqual(host.warnings, []);
  await host.dispose();
});

test('M7-S3b real runtime: an exhausted auto budget stays budget_exhausted and returns the original decision without throwing', async (t) => {
  const host = await bootHost(t, { disclosureConfig: { recallBudget: { autoNewPerStep: 1 } } });
  const agent = { id: AGENT_ID }; const msg = user('budget-u1', QUERY);
  const decision = { kind: 'continue', messages: [msg] };
  const out = await host.preStep({ agent, turn: 1, messages: [msg] }, async () => decision);
  assert.equal(out, decision);
  assert.equal(host.made.made.length, 0);
  const gate = host.runtime().services.disclosureGate;
  const direct = gate.semanticCard(audit(AGENT_ID, 0));
  assert.equal(direct.status, 'suppressed');
  assert.equal(direct.injected, false);
  assert.equal(direct.reason, 'budget_exhausted');
  assert.equal(direct.code, 'DISCLOSURE_BUDGET_EXCEEDED');
  const budget = gate.budgetStatus(audit(AGENT_ID, 0));
  assert.equal(budget.limits.autoNewPerStep, 1);
  assert.equal(budget.auto.cardsThisTurn, 0);
  assert.equal(budget.auto.tokensRetained, 0);
  assert.equal(budget.auto.observedMaterials, 0);
  assert.deepEqual(host.warnings, []);
  await host.dispose();
});
