// M7.2c1 host experience telemetry flow tests (real gate + real observer, no LLM).
// M7.2c1-fix: observer coverage goes through the real createHostPlugin + createEngramRuntime
// assembly and only drives it with host session events (no direct observer construction).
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
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { embeddingLocalPlugin } from '../../../system/embedding-local/src/index.js';
import { indexEnginePlugin } from '../../../system/index-engine/src/index.js';
import { disclosureGatePlugin, DISCLOSURE_GATE_SERVICE } from '../../../system/disclosure-gate/src/index.js';
import { createPreStepHandler, createCompactionEpochTracker } from '../host-hooks.js';
import { createHostPlugin } from '../host-plugin-core.js';
import { createEngramRuntime } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c1-host-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(disclosureGatePlugin, { now: () => 1_800_000_000_000, secret: 'm72c1-host-secret', provider: undefined }).whenReady();
  return { kernel, switches: kernel.ctx.get('featureSwitches'), experience: kernel.ctx.get('experiencePack'), writeGate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'), index: kernel.ctx.get('indexEngine'), gate: kernel.ctx.get(DISCLOSURE_GATE_SERVICE), telemetry: kernel.ctx.get('experienceTelemetry') };
}
function activeExperience(b, text, extra = {}) {
  const n = b.experience.capture({ text, ...extra });
  let current = b.writeGate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = b.writeGate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function preStepFor(b, lastCard) {
  const runtime = { services: {
    indexEngine: b.index,
    autoProduction: null,
    disclosureGate: {
      semanticCard: (context) => { const card = b.gate.semanticCard(context); lastCard.value = card; return card; },
      bindSemanticCardMessages: () => true,
      resolveRuleRecall: () => ({ messages: [] }),
    },
  } };
  return createPreStepHandler({ createUserMessage: (args) => ({ id: 'host-message-1', ...args }), getRuntime: async () => runtime, compactionTracker: createCompactionEpochTracker(), now: () => 1_800_000_000_000 });
}
function hostInput(sessionId, turn, text) {
  return { agent: { id: sessionId, session: { id: sessionId } }, turn, messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }] };
}
function userMessage(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function refTokenFromMessage(message) {
  const text = Array.isArray(message && message.content) ? message.content.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('\n') : '';
  const tokens = text.split(/\s+/).filter((token) => /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token));
  assert.ok(tokens.length > 0, 'semantic card message contains a signed ref token');
  return tokens[0];
}

// Real host assembly: createHostPlugin.apply with the real createEngramRuntime dependency chain.
// Fake ctx only records the host event handlers/tools/effects; all gate, observer, telemetry and
// growth behavior runs in the real runtime that the host plugin itself constructs.
async function bootHostAssembly(t, prepare) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c1fix-host-'));
  const seed = await createEngramRuntime({ dataRoot: root });
  let seeded;
  try { seeded = await prepare(seed); await seed.services.indexEngine.rebuild(); } finally { await seed.dispose(); }
  const effects = []; const tools = []; const handlers = new Map(); const warnings = []; const made = [];
  let runtime = null; let disposed = false; let onReady; const ready = new Promise((resolve) => { onReady = resolve; });
  const ctx = {
    effect(fn) { effects.push(fn()); return () => {}; },
    tools: { register(definition) { tools.push(definition); return () => {}; } },
    skills: { registerProvider() { return () => {}; } },
    on(event, handler) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(handler); return () => {}; },
    inject() {},
    logger: { error(...args) { warnings.push(['error', ...args]); }, warn(...args) { warnings.push(['warn', ...args]); } },
  };
  const plugin = createHostPlugin({
    defineTool: (spec) => spec,
    createUserMessage: (input) => { const message = { id: 'host-injected-' + String(made.length + 1), role: 'user', ...input }; made.push(message); return message; },
    createRuntime: async (options) => { runtime = await createEngramRuntime(options); onReady(runtime); return runtime; },
  });
  plugin.apply(ctx, { dataRoot: root, autoSleep: false });
  const rt = await ready;
  await new Promise((resolve) => setImmediate(resolve));
  t.after(async () => {
    if (!disposed) { disposed = true; try { await effects[0]?.(); } catch {} }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch {}
  });
  const emit = (event, ...args) => { let result; for (const handler of handlers.get(event) ?? []) result = handler(...args); return result; };
  return { root, runtime: rt, seeded, preStep: handlers.get('agent/pre-step')[0], emit, handlers, made, warnings, tools };
}
function hostSessionEvents(host, sessionId) {
  const session = { id: sessionId };
  const emit = (seq, event) => host.emit('session/event', session, { seq, ...event });
  const call = (seq, callId, name) => emit(seq, { type: 'tool/call', data: { turn: 0, step: 0, callId, name, arguments: '{}' } });
  const result = (seq, callId, options = {}) => emit(seq, { type: 'tool/result', data: {
    turn: 0, step: 0,
    ...(options.error ? { error: options.error } : {}),
    message: {
      id: 'host-tr-' + seq, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
      ...(options.isError ? { isError: true } : {}),
      content: [{ type: 'text', text: options.text ?? '{}' }],
    },
  } });
  return { session, emit, call, result };
}

test('host-hooks pre-step produces recalled telemetry through the real disclosure gate', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'helios host hook recall practice when verifying', { title: 'Helios', scope: 'tests' });
  b.index.rebuild();
  const lastCard = { value: null };
  const handler = preStepFor(b, lastCard);
  await handler(hostInput('host-session-1', 0, 'helios host hook recall practice when verifying'), async () => ({ kind: 'continue', messages: [] }));
  assert.ok(lastCard.value && lastCard.value.status === 'ok');
  const listed = b.gate.lessonUsage({ lessonId: exp.id });
  assert.equal(listed.events.length, 1);
  assert.equal(listed.events[0].event, 'recalled');
  assert.equal(listed.events[0].sessionId, 'host-session-1');
  assert.equal(listed.events[0].stage, 'active');
  assert.ok(listed.events[0].epoch.includes('dsh-compaction-v1:'));
});

test('opened and read from host-hooks refs are recorded with the host session and compaction epoch', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'selene host hook open read practice when verifying', { title: 'Selene', scope: 'tests' });
  b.index.rebuild();
  const lastCard = { value: null };
  const handler = preStepFor(b, lastCard);
  await handler(hostInput('host-session-2', 3, 'selene host hook open read practice when verifying'), async () => ({ kind: 'continue', messages: [] }));
  const token = lastCard.value.refs[0];
  assert.equal(b.gate.open({ ref: token }).kind, 'experience');
  assert.equal(b.gate.read({ ref: token, full: true }, { sessionId: 'host-session-2', turnId: '3', contextEpoch: 'dsh-compaction-v1:0' }).tier, 3);
  const events = b.gate.lessonUsage({ lessonId: exp.id }).events;
  assert.deepEqual(events.map((event) => event.event), ['recalled', 'opened', 'read']);
  for (const event of events) {
    assert.equal(event.sessionId, 'host-session-2');
    assert.equal(event.epoch, 'dsh-compaction-v1:0');
  }
});

test('real host assembly drives the observer through host tool results and session end', async (t) => {
  const host = await bootHostAssembly(t, async (seed) => ({
    experience: activeExperience({ experience: seed.services.experiencePack, writeGate: seed.services.writeGate }, 'helios host event practice when verifying', { title: 'Helios', scope: 'tests' }),
  }));
  const exp = host.seeded.experience;
  host.runtime.services.featureSwitches.setEnabled('experience.telemetry', true);
  const agent = { id: 'host-event-session-1', session: { id: 'host-event-session-1' } };
  const query = 'helios host event practice when verifying';
  const prompt = userMessage('host-u1', query);
  const decision = { kind: 'continue', messages: [prompt] };
  const stepped = await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => decision);
  assert.notEqual(stepped, decision);
  assert.equal(stepped.messages.length, 2);
  const token = refTokenFromMessage(host.made[0]);
  const definitions = Object.fromEntries(host.tools.map((definition) => [definition.name, definition]));
  assert.equal((await definitions.engram_open.execute({ ref: token }, { agent })).tier, 2);
  assert.equal((await definitions.engram_read.execute({ ref: token, full: true }, { agent })).tier, 3);

  const events = hostSessionEvents(host, 'host-event-session-1');
  events.call(1, 'call-read', 'engram_read');
  events.result(2, 'call-read', { text: JSON.stringify({ tier: 3 }) });
  const afterUse = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }).events;
  assert.deepEqual(afterUse.map((event) => event.event), ['recalled', 'opened', 'read', 'used']);
  assert.equal(afterUse[3].sourceKind, 'auto-production.tool-result');
  assert.equal(afterUse[3].sessionId, 'host-event-session-1');
  assert.equal(afterUse[3].epoch, 'dsh-compaction-v1:0');

  events.call(3, 'call-pwsh', 'pwsh');
  events.result(4, 'call-pwsh', { isError: true, error: { name: 'ToolError', code: 'TOOL_FAILED', reason: 'exit code 1' }, text: 'exit code 1' });
  const feedback = host.runtime.services.governance.listFeedback({ nodeId: exp.id });
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].outcome, 'hurt');
  assert.equal(feedback[0].actor, 'experience-outcome-observer');
  assert.equal(host.runtime.services.experiencePack.get(exp.id).state, 'weakened');

  events.emit(5, { type: 'turn/end', data: { turn: 0, reason: 'completed' } });
  events.emit(6, { type: 'turn/end', data: { turn: 0, reason: 'completed' } });
  host.emit('session/disposed', events.session);
  const listed = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }).events;
  assert.deepEqual(listed.map((event) => event.event), ['recalled', 'opened', 'read', 'used', 'outcome_observed', 'session_ended']);
  assert.equal(listed[4].meta.enum, 'hurt');
  assert.equal(listed[5].sessionId, 'host-event-session-1');
  for (const event of listed) assert.match(event.sourceRefHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(host.warnings, []);
});

test('model self-description and outcome claims never produce helped or hurt through the host', async (t) => {
  const host = await bootHostAssembly(t, async (seed) => ({
    experience: activeExperience({ experience: seed.services.experiencePack, writeGate: seed.services.writeGate }, 'leto model claim practice when verifying', { title: 'Leto', scope: 'tests' }),
  }));
  const exp = host.seeded.experience;
  host.runtime.services.featureSwitches.setEnabled('experience.telemetry', true);
  const agent = { id: 'host-claim-session', session: { id: 'host-claim-session' } };
  const prompt = userMessage('host-claim-u1', 'leto model claim practice when verifying');
  await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  assert.equal(host.made.length, 1);
  const events = hostSessionEvents(host, 'host-claim-session');
  events.emit(1, { type: 'assistant/message', data: { turn: 0, step: 0, message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: 'Lesson helped, outcome helped, used it.' }] } } });
  events.call(2, 'call-pwsh-claim', 'pwsh');
  events.result(3, 'call-pwsh-claim', { text: 'ok' });
  const listed = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }).events;
  assert.deepEqual(listed.map((event) => event.event), ['recalled']);
  assert.equal(host.runtime.services.governance.listFeedback({ nodeId: exp.id }).length, 0);
  assert.equal(host.runtime.services.experiencePack.get(exp.id).state, 'active');
  assert.deepEqual(host.warnings, []);
});

test('telemetry switch off drives zero host observer writes and reads back disabled', async (t) => {
  const host = await bootHostAssembly(t, async (seed) => ({
    experience: activeExperience({ experience: seed.services.experiencePack, writeGate: seed.services.writeGate }, 'off host event practice when verifying telemetry', { title: 'Off host', scope: 'tests' }),
  }));
  const exp = host.seeded.experience;
  assert.equal(host.runtime.services.featureSwitches.isEnabled('experience.telemetry'), false);
  const agent = { id: 'host-off-session', session: { id: 'host-off-session' } };
  const prompt = userMessage('host-off-u1', 'off host event practice when verifying telemetry');
  await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  assert.equal(host.made.length, 1);
  const token = refTokenFromMessage(host.made[0]);
  const definitions = Object.fromEntries(host.tools.map((definition) => [definition.name, definition]));
  assert.equal((await definitions.engram_read.execute({ ref: token, full: true }, { agent })).tier, 3);
  const events = hostSessionEvents(host, 'host-off-session');
  events.call(1, 'call-read-off', 'engram_read');
  events.result(2, 'call-read-off', { text: '{}' });
  events.call(3, 'call-pwsh-off', 'pwsh');
  events.result(4, 'call-pwsh-off', { isError: true, error: { name: 'ToolError', code: 'TOOL_FAILED' }, text: 'exit code 1' });
  events.emit(5, { type: 'turn/end', data: { turn: 0, reason: 'completed' } });
  host.emit('session/disposed', events.session);
  const gateView = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id });
  assert.deepEqual(gateView, { disabled: true, reason: 'experience.telemetry', events: [] });
  assert.deepEqual(host.runtime.services.experiencePack.lessonUsage({ lessonId: exp.id }), { disabled: true, reason: 'experience.telemetry', events: [] });
  assert.equal(host.runtime.services.experiencePack.get(exp.id).state, 'active');
  assert.equal(host.runtime.services.governance.listFeedback({ nodeId: exp.id }).length, 0);
  assert.equal(host.runtime.services.sqliteStore.get("SELECT name FROM sqlite_master WHERE type='table' AND name='experience_usage_events'"), undefined);
  assert.deepEqual(host.warnings, []);
});

test('host telemetry never stores prompt, answer, experience body or raw reference tokens', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.telemetry', true);
  const body = 'PHOSPHOR-BODY-SECRET always hash before rotation';
  const prompt = 'PHOSPHOR-PROMPT-SECRET always hash before rotation';
  const exp = activeExperience(b, body, { title: 'PHOSPHOR-TITLE-SECRET', scope: 'tests' });
  b.index.rebuild();
  const lastCard = { value: null };
  const handler = preStepFor(b, lastCard);
  await handler(hostInput('host-session-6', 0, prompt), async () => ({ kind: 'continue', messages: [] }));
  const token = lastCard.value.refs[0];
  b.gate.open({ ref: token });
  b.gate.read({ ref: token, full: true }, { sessionId: 'host-session-6', turnId: '0', contextEpoch: 'dsh-compaction-v1:0' });
  const serialized = JSON.stringify(b.gate.lessonUsage({ lessonId: exp.id }).events);
  for (const forbidden of ['PHOSPHOR-BODY-SECRET', 'PHOSPHOR-PROMPT-SECRET', 'PHOSPHOR-TITLE-SECRET', token]) {
    assert.equal(serialized.includes(forbidden), false, 'telemetry leaked: ' + forbidden);
  }
  for (const event of b.gate.lessonUsage({ lessonId: exp.id }).events) {
    assert.deepEqual(Object.keys(event.meta).every((key) => ['tier', 'count', 'length', 'bytes', 'hash', 'enum', 'reason'].includes(key)), true);
  }
});
