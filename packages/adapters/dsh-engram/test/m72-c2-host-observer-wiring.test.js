// M7.2c2 host observer consumption tests (trial stage, pure envelopes, idempotency, switches).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { createHostPlugin } from '../host-plugin-core.js';
import { experienceToolResultEnvelope, experienceSessionEndEnvelope } from '../host-hooks.js';

function activeExperience(seed, text, extra = {}) {
  const { experiencePack, writeGate } = seed.services;
  const n = experiencePack.capture({ text, ...extra });
  let current = writeGate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = writeGate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function trialCandidate(seed, text, extra = {}) {
  const { experiencePack, governance } = seed.services;
  const node = experiencePack.capture({ text, title: extra.title ?? 'Trial candidate', scope: 'tests', conditions: ['tests'], ...extra });
  const source = governance.addSource({ kind: 'conversation', uri: 'host-trial://' + node.id });
  experiencePack.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: source.id, excerpt: text });
  return experiencePack.get(node.id);
}
async function bootHostAssembly(t, prepare) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c2-host-'));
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
function userMessage(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function refTokenFromMessage(message) {
  const text = Array.isArray(message && message.content) ? message.content.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('\n') : '';
  const tokens = text.split(/\s+/).filter((token) => /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token));
  assert.ok(tokens.length > 0, 'host message contains a signed ref token');
  return tokens[0];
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

test('pure tool-result envelope carries only identity/enums and drops prompt, answer and body text', () => {
  const secret = 'HOST-ENVELOPE-BODY-SECRET';
  const event = { seq: 7, type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'call-1', isError: false, content: [{ type: 'text', text: secret }], answer: secret } } };
  const envelope = experienceToolResultEnvelope({ sessionId: 'host-s', event, toolName: 'engram_read', callId: 'call-1', epoch: 'dsh-compaction-v1:0', lessonIds: ['lesson-1', 'lesson-1', 'lesson-2', ''] });
  assert.ok(envelope); assert.equal(Object.isFrozen(envelope), true);
  assert.deepEqual({ ...envelope, lessonIds: [...envelope.lessonIds] }, {
    kind: 'tool.result', toolName: 'engram_read', ok: true, isError: false, sessionId: 'host-s',
    epoch: 'dsh-compaction-v1:0', lessonIds: ['lesson-1', 'lesson-2'],
    sourceRef: 'dsh-session:host-s:seq:7:tool:engram_read:call:call-1',
  });
  const serialized = JSON.stringify(envelope);
  for (const needle of [secret, 'PROMPT', 'ANSWER', '"text"', '"content"']) assert.equal(serialized.includes(needle), false, needle);
  const errorEnvelope = experienceToolResultEnvelope({ sessionId: 'host-s', event: { seq: 8, type: 'tool/result', data: { error: { code: 'FAIL' }, message: { role: 'tool', toolCallId: 'c2', isError: true } } }, toolName: 'pwsh', callId: 'c2', epoch: 'e', lessonIds: ['l'] });
  assert.equal(errorEnvelope.ok, false); assert.equal(errorEnvelope.isError, true);
  assert.equal(experienceToolResultEnvelope({ sessionId: 'host-s', event: { seq: 1, type: 'assistant/message', data: { message: { role: 'tool' } } }, toolName: 'engram_read', epoch: 'e', lessonIds: [] }), null);
  assert.equal(experienceToolResultEnvelope({ sessionId: '', event, toolName: 'engram_read', epoch: 'e', lessonIds: [] }), null);
  assert.equal(experienceToolResultEnvelope({ sessionId: 'host-s', event: { type: 'tool/result', data: { message: { role: 'user' } } }, toolName: 'engram_read', epoch: 'e', lessonIds: [] }), null);
});

test('pure session-end envelope accepts only a usable session id', () => {
  assert.deepEqual({ ...experienceSessionEndEnvelope('  host-session  ') }, { kind: 'session.ended', sessionId: 'host-session' });
  assert.equal(Object.isFrozen(experienceSessionEndEnvelope('host-session')), true);
  for (const value of ['', '   ', null, undefined, 7, {}]) assert.equal(experienceSessionEndEnvelope(value), null);
});

test('host pre-step injects explicitly labeled trial messages only when experience.trial is on', async (t) => {
  const text = 'trial host recall practice when observing';
  const host = await bootHostAssembly(t, async (seed) => ({ candidate: trialCandidate(seed, text) }));
  host.runtime.services.featureSwitches.setEnabled('experience.telemetry', true);
  const agent = { id: 'host-trial-session-1', session: { id: 'host-trial-session-1' } };
  const prompt = userMessage('host-trial-u1', text);
  const off = await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  assert.equal(host.made.length, 0, 'trial off injects no candidate');
  assert.equal(off.messages.length, 1);
  host.runtime.services.featureSwitches.setEnabled('experience.trial', true);
  const decision = { kind: 'continue', messages: [prompt] };
  const stepped = await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => decision);
  assert.equal(host.made.length, 1);
  assert.equal(stepped.messages.length, 2);
  const content = host.made[0].content[0].text;
  assert.match(content, /trial only/i);
  const recalled = host.runtime.services.disclosureGate.lessonUsage({ lessonId: host.seeded.candidate.id }).events;
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0].event, 'recalled');
  assert.equal(recalled[0].stage, 'trial');
  assert.equal(host.runtime.services.experiencePack.get(host.seeded.candidate.id).state, 'candidate');
});

test('host tool result from a recalled trial candidate records used/outcome at stage trial without activation', async (t) => {
  const text = 'trial host outcome practice when observing';
  const host = await bootHostAssembly(t, async (seed) => ({ candidate: trialCandidate(seed, text, { title: 'Host trial' }) }));
  const switches = host.runtime.services.featureSwitches;
  switches.setEnabled('experience.telemetry', true);
  switches.setEnabled('experience.trial', true);
  const agent = { id: 'host-trial-session-2', session: { id: 'host-trial-session-2' } };
  const prompt = userMessage('host-trial-u2', text);
  await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  assert.equal(host.made.length, 1);
  const token = refTokenFromMessage(host.made[0]);
  const definitions = Object.fromEntries(host.tools.map((definition) => [definition.name, definition]));
  assert.equal((await definitions.engram_open.execute({ ref: token }, { agent })).tier, 2);
  assert.equal((await definitions.engram_read.execute({ ref: token, full: true }, { agent })).tier, 3);
  const events = hostSessionEvents(host, 'host-trial-session-2');
  events.call(1, 'call-trial-read', 'engram_read');
  events.result(2, 'call-trial-read', { text: '{"tier":3}' });
  events.call(3, 'call-trial-run', 'pwsh');
  events.result(4, 'call-trial-run', { text: 'ok' });
  const listed = host.runtime.services.disclosureGate.lessonUsage({ lessonId: host.seeded.candidate.id }).events;
  assert.deepEqual(listed.map((event) => event.event), ['recalled', 'opened', 'read', 'used', 'outcome_observed']);
  assert.ok(listed.every((event) => event.stage === 'trial'), 'trial stage is preserved end to end');
  assert.equal(listed[4].meta.enum, 'helped');
  const feedback = host.runtime.services.governance.listFeedback({ nodeId: host.seeded.candidate.id });
  assert.equal(feedback.length, 1); assert.equal(feedback[0].outcome, 'helped'); assert.equal(feedback[0].actor, 'experience-outcome-observer');
  assert.equal(host.runtime.services.experiencePack.get(host.seeded.candidate.id).state, 'candidate', 'one support never activates');
  assert.deepEqual(host.warnings, []);
});

test('host real non-Engram result after use records one idempotent outcome and never invents usage for irrelevant tools', async (t) => {
  const text = 'host active idempotent practice when verifying';
  const host = await bootHostAssembly(t, async (seed) => ({ experience: activeExperience(seed, text, { title: 'Host active', scope: 'tests' }) }));
  const exp = host.seeded.experience;
  host.runtime.services.featureSwitches.setEnabled('experience.telemetry', true);
  const agent = { id: 'host-active-session', session: { id: 'host-active-session' } };
  const prompt = userMessage('host-active-u1', text);
  await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  const token = refTokenFromMessage(host.made[0]);
  const definitions = Object.fromEntries(host.tools.map((definition) => [definition.name, definition]));
  await definitions.engram_open.execute({ ref: token }, { agent });
  await definitions.engram_read.execute({ ref: token, full: true }, { agent });
  const events = hostSessionEvents(host, 'host-active-session');
  events.call(1, 'call-other', 'pwsh');
  events.result(2, 'call-other', { text: 'ok' });
  let listed = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }).events;
  assert.deepEqual(listed.map((event) => event.event), ['recalled', 'opened', 'read'], 'non-Engram tool before use is not used/outcome');
  events.call(3, 'call-read', 'engram_read');
  events.result(4, 'call-read', { text: '{}' });
  events.call(5, 'call-fail', 'pwsh');
  events.result(6, 'call-fail', { isError: true, error: { code: 'FAIL' }, text: 'failed' });
  events.call(7, 'call-ok', 'pwsh');
  events.result(8, 'call-ok', { text: 'ok' });
  listed = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }).events;
  assert.equal(listed.filter((event) => event.event === 'used').length, 1);
  assert.equal(listed.filter((event) => event.event === 'outcome_observed').length, 1, 'pending outcome is marked once');
  assert.equal(listed.find((event) => event.event === 'outcome_observed').meta.enum, 'hurt');
  assert.equal(host.runtime.services.governance.listFeedback({ nodeId: exp.id }).length, 1);
  assert.equal(host.runtime.services.experiencePack.get(exp.id).state, 'weakened');
});

test('host turn-end and session dispose consume session-end envelopes idempotently and model claims stay noops', async (t) => {
  const text = 'host session ended practice when verifying';
  const host = await bootHostAssembly(t, async (seed) => ({ experience: activeExperience(seed, text, { title: 'Host end', scope: 'tests' }) }));
  const exp = host.seeded.experience;
  host.runtime.services.featureSwitches.setEnabled('experience.telemetry', true);
  const agent = { id: 'host-end-session', session: { id: 'host-end-session' } };
  const prompt = userMessage('host-end-u1', text);
  await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  const events = hostSessionEvents(host, 'host-end-session');
  events.emit(1, { type: 'assistant/message', data: { turn: 0, step: 0, message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: 'It helped! used, outcome helped.' }] } } });
  events.emit(2, { type: 'turn/end', data: { turn: 0, reason: 'completed' } });
  events.emit(3, { type: 'turn/end', data: { turn: 0, reason: 'completed' } });
  host.emit('session/disposed', events.session);
  host.emit('session/disposed', events.session);
  const listed = host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }).events;
  assert.deepEqual(listed.map((event) => event.event), ['recalled', 'session_ended']);
  assert.equal(listed[1].sessionId, 'host-end-session');
  assert.equal(host.runtime.services.governance.listFeedback({ nodeId: exp.id }).length, 0, 'model claim never becomes helped/hurt');
  assert.equal(host.runtime.services.experiencePack.get(exp.id).state, 'active');
});

test('telemetry off keeps host trial messages but writes nothing and reads back the disabled shape', async (t) => {
  const text = 'host off practice when verifying telemetry';
  const host = await bootHostAssembly(t, async (seed) => ({ experience: activeExperience(seed, text, { title: 'Host off', scope: 'tests' }) }));
  const exp = host.seeded.experience;
  assert.equal(host.runtime.services.featureSwitches.isEnabled('experience.telemetry'), false);
  const agent = { id: 'host-off-session', session: { id: 'host-off-session' } };
  const prompt = userMessage('host-off-u1', text);
  await host.preStep({ agent, turn: 0, messages: [prompt] }, async () => ({ kind: 'continue', messages: [prompt] }));
  const token = refTokenFromMessage(host.made[0]);
  const definitions = Object.fromEntries(host.tools.map((definition) => [definition.name, definition]));
  await definitions.engram_read.execute({ ref: token, full: true }, { agent });
  const events = hostSessionEvents(host, 'host-off-session');
  events.call(1, 'call-off', 'engram_read');
  events.result(2, 'call-off', { text: '{}' });
  events.emit(3, { type: 'turn/end', data: { turn: 0, reason: 'completed' } });
  assert.deepEqual(host.runtime.services.disclosureGate.lessonUsage({ lessonId: exp.id }), { disabled: true, reason: 'experience.telemetry', events: [] });
  assert.deepEqual(host.runtime.services.experiencePack.lessonUsage({ lessonId: exp.id }), { disabled: true, reason: 'experience.telemetry', events: [] });
  assert.equal(host.runtime.services.sqliteStore.get("SELECT name FROM sqlite_master WHERE type='table' AND name='experience_usage_events'"), undefined);
  assert.equal(host.runtime.services.governance.listFeedback({ nodeId: exp.id }).length, 0);
  assert.deepEqual(host.warnings, []);
});
