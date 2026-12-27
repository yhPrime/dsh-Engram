// M7.2c1 host-hooks experience telemetry flow tests (real gate + real observer, no LLM).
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
import { ExperienceOutcomeObserver } from '../../../system/auto-production/src/index.js';
import { createPreStepHandler, createCompactionEpochTracker } from '../host-hooks.js';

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

test('session_ended and outcome_observed come from real referencable events and real feedback', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'eos host observer outcome practice when verifying', { title: 'Eos', scope: 'tests' });
  b.index.rebuild();
  const lastCard = { value: null };
  const handler = preStepFor(b, lastCard);
  await handler(hostInput('host-session-3', 0, 'eos host observer outcome practice when verifying'), async () => ({ kind: 'continue', messages: [] }));
  const observer = new ExperienceOutcomeObserver({ experiencePack: b.experience, telemetry: b.telemetry, switches: b.switches, now: () => 1_800_000_000_000 });
  observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', sessionId: 'host-session-3', epoch: 'dsh-compaction-v1:0', lessonId: exp.id, sourceRef: 'tool:result:17', ok: true });
  const outcome = observer.observe({ kind: 'tool.result', toolName: 'engram_read', sessionId: 'host-session-3', epoch: 'dsh-compaction-v1:0', lessonId: exp.id, sourceRef: 'tool:result:17', outcome: 'helped', evidenceKind: 'tool-result', observed: true, ok: true });
  assert.equal(outcome.status, 'observed');
  assert.equal(outcome.recorded, true);
  assert.equal(b.governance.listFeedback({ nodeId: exp.id }).filter((item) => item.outcome === 'helped').length, 1);
  const ended = observer.sessionEnded({ sessionId: 'host-session-3' });
  assert.ok(ended.events.some((event) => event.event === 'session_ended'));
  const events = b.gate.lessonUsage({ lessonId: exp.id }).events;
  assert.ok(events.some((event) => event.event === 'outcome_observed' && event.sessionId === 'host-session-3'));
  assert.ok(events.some((event) => event.event === 'session_ended' && event.sessionId === 'host-session-3'));
  assert.ok(events.some((event) => event.event === 'used' && event.sourceKind === 'auto-production.tool-result'));
  for (const event of events) assert.match(event.sourceRefHash, /^[0-9a-f]{64}$/);
});

test('model self-description does not record helped or hurt outcomes', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'leto model claim practice when verifying', { title: 'Leto', scope: 'tests' });
  const observer = new ExperienceOutcomeObserver({ experiencePack: b.experience, telemetry: b.telemetry, switches: b.switches });
  const claimed = observer.observe({ kind: 'assistant.message', actorRole: 'assistant', outcome: 'helped', sessionId: 'host-session-4', epoch: 'epoch-1', lessonId: exp.id, sourceRef: 'assistant:text' });
  assert.equal(claimed.recorded, false);
  assert.equal(claimed.status, 'unknown');
  const claimedOutcome = observer.observeOutcome({ actorRole: 'assistant', outcome: 'helped', sessionId: 'host-session-4', epoch: 'epoch-1', lessonId: exp.id, sourceRef: 'assistant:text', evidenceKind: 'tool-result', observed: true });
  assert.equal(claimedOutcome.recorded, false);
  assert.equal(b.governance.listFeedback({ nodeId: exp.id }).length, 0);
  assert.equal(b.gate.lessonUsage({ lessonId: exp.id }).events.length, 0);
});

test('telemetry switch off reads back disabled on gate and experience pack with zero writes', async (t) => {
  const b = await boot(t);
  assert.equal(b.switches.isEnabled('experience.telemetry'), false);
  const exp = activeExperience(b, 'off host practice when verifying telemetry', { title: 'Off host', scope: 'tests' });
  b.index.rebuild();
  const lastCard = { value: null };
  const handler = preStepFor(b, lastCard);
  await handler(hostInput('host-session-5', 0, 'off host practice when verifying telemetry'), async () => ({ kind: 'continue', messages: [] }));
  assert.equal(lastCard.value.status, 'ok');
  const gateView = b.gate.lessonUsage({ lessonId: exp.id });
  assert.deepEqual(gateView, { disabled: true, reason: 'experience.telemetry', events: [] });
  const packView = b.experience.lessonUsage({ lessonId: exp.id });
  assert.deepEqual(packView, { disabled: true, reason: 'experience.telemetry', events: [] });
  const observer = new ExperienceOutcomeObserver({ experiencePack: b.experience, telemetry: b.telemetry, switches: b.switches });
  const disabled = observer.sessionEnded({ sessionId: 'host-session-5' });
  assert.equal(disabled.status, 'disabled');
  assert.equal(b.kernel.ctx.get('sqliteStore').get("SELECT name FROM sqlite_master WHERE type='table' AND name='experience_usage_events'"), undefined);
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
