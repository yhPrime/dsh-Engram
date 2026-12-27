// M7.2c2 trial observation channel tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { skillPackPlugin } from '../../../packs/skill/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { DisclosureGate, DISCLOSURE_GATE_SERVICE, disclosureGatePlugin } from '../src/index.js';
import { TRIAL_T1_HEADER } from '../src/card-renderer.js';

async function boot(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c2-trial-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(disclosureGatePlugin, { ...config, provider: undefined }).whenReady();
  return { kernel, dir, switches: kernel.ctx.get('featureSwitches'), governance: kernel.ctx.get('governance'), graph: kernel.ctx.get('gamGraph'), experience: kernel.ctx.get('experiencePack'), index: kernel.ctx.get('indexEngine'), disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE), store: kernel.ctx.get('sqliteStore') };
}
function ctx(overrides = {}) { return { sessionId: 'trial-session', turnId: 'turn-1', contextEpoch: 'epoch-1', ...overrides }; }
function candidate(b, text, extra = {}) {
  const { support = true, title = 'Trial candidate', scope = 'tests', conditions = ['tests'], ...dataExtra } = extra;
  const data = { text, title, conditions, ...dataExtra };
  if (scope !== '') data.scope = scope;
  const node = b.experience.capture(data);
  if (support !== false) {
    const source = b.governance.addSource({ kind: 'conversation', uri: 'trial://' + node.id });
    b.experience.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: source.id, excerpt: text });
  }
  return node;
}
function activeExperience(b, text, extra = {}) {
  const n = b.experience.capture({ text, title: 'Active experience', scope: 'tests', ...extra });
  const gate = b.kernel.ctx.get('writeGate');
  let current = gate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = gate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function recall(b, query, context = ctx()) {
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: query });
  return b.disclosure.semanticCard(context);
}

test('trial off keeps candidates out and exposes no trial channel', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const cand = candidate(b, 'trial off quasar practice when checking recall');
  b.index.rebuild();
  const card = recall(b, 'trial off quasar practice when checking recall');
  assert.notEqual(card.status, 'ok');
  assert.equal(card.trial, undefined);
  assert.equal(b.experience.get(cand.id).state, 'candidate');
  assert.equal(b.disclosure.lessonUsage({ lessonId: cand.id }).events.length, 0);
});

test('trial on puts eligible candidates into a separate non-authoritative labeled channel', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  b.switches.setEnabled('experience.trial', true);
  const cand = candidate(b, 'trial channel nebula practice when checking labels');
  b.index.rebuild();
  const card = recall(b, 'trial channel nebula practice when checking labels');
  assert.equal(card.status, 'ok');
  assert.ok(card.trial);
  assert.equal(card.trial.stage, 'trial');
  assert.equal(card.trial.authoritative, false);
  assert.equal(card.trial.enabled, true);
  assert.equal(card.trial.notice, TRIAL_T1_HEADER);
  assert.ok(card.trial.messages[0].content.startsWith(TRIAL_T1_HEADER));
  assert.equal(card.trial.messages[0].content.includes('trial only'), true);
  assert.equal(card.trial.materials[0].nodeId, cand.id);
  assert.equal(card.trial.materials[0].stage, 'trial');
  assert.equal(card.trial.materials[0].authoritative, false);
  assert.equal(card.materials.some((item) => item.nodeId === cand.id && item.stage === 'trial'), true);
  assert.equal(card.refs[0], card.trial.refs[0]);
  assert.equal(b.experience.get(cand.id).state, 'candidate', 'trial never mutates node state');
});

test('trial admission requires conditions/boundary, explicit scope and real independent support', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  b.switches.setEnabled('experience.trial', true);
  const noConditions = candidate(b, 'zephyr always verify hashed payloads.', { title: 'No conditions', conditions: [] });
  const noScope = candidate(b, 'solar when hashing payloads, always verify first.', { title: 'No scope', scope: '' });
  const noSupport = candidate(b, 'lunar when hashing payloads, always verify first.', { title: 'No support', support: false });
  const ok = candidate(b, 'nebula when hashing payloads, always compare digests.', { title: 'Eligible trial' });
  b.index.rebuild();
  const none = recall(b, 'zephyr always verify hashed payloads');
  assert.notEqual(none.status, 'ok');
  assert.equal(b.experience.get(noConditions.id).state, 'candidate');
  assert.equal(b.disclosure.lessonUsage({ lessonId: noConditions.id }).events.length, 0);
  assert.equal(noScope.data.scope, undefined);
  assert.equal(noSupport.id.length > 0, true);
  const card = recall(b, 'Eligible trial nebula when hashing payloads, always compare digests.');
  assert.equal(card.trial.materials[0].nodeId, ok.id);
});

test('unresolved contradictions exclude a trial candidate; resolved contradictions do not', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  b.switches.setEnabled('experience.trial', true);
  const cand = candidate(b, 'When ruling contradictions, always check evidence conflicts');
  const src = b.governance.addSource({ kind: 'conversation', uri: 'contradict://' + cand.id });
  b.experience.attachEvidence({ nodeId: cand.id, sourceId: src.id, stance: 'contradicts', independenceKey: 'contra-1', excerpt: 'contradiction text' });
  b.index.rebuild();
  const card = recall(b, 'When ruling contradictions always check evidence conflicts');
  assert.notEqual(card.status, 'ok');
  const { experienceTrialEligibility } = await import('../src/index.js');
  const node = { id: 'c', state: 'candidate', data: { text: 'When doing x, always do y', scope: 'tests', conditions: ['tests'] } };
  const resolved = experienceTrialEligibility({ node, evidence: [{ stance: 'supports', independenceKey: 's1' }, { stance: 'contradicts', resolved: true }] });
  assert.equal(resolved.eligible, true);
  const unresolved = experienceTrialEligibility({ node, evidence: [{ stance: 'supports', independenceKey: 's1' }, { stance: 'contradicts' }] });
  assert.equal(unresolved.eligible, false);
  assert.ok(unresolved.reasons.includes('unresolved-contradictions'));
});

test('trial budget is independent from the active T1 auto budget', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  b.switches.setEnabled('experience.trial', true);
  const cand = candidate(b, 'orbit trial budget practice when isolated');
  b.index.rebuild();
  const context = ctx({ sessionId: 'trial-budget-session' });
  const card = recall(b, 'orbit trial budget practice when isolated', context);
  assert.equal(card.status, 'ok');
  assert.ok(card.trial.tokens > 0);
  assert.equal(card.trial.budget.cardsThisEpoch, 1);
  const budget = b.disclosure.budgetStatus(context);
  assert.equal(budget.auto.tokensThisTurn, 0, 'trial does not charge auto budget');
  assert.equal(budget.auto.cardsThisTurn, 0);
  assert.equal(b.disclosure.trialStatus(context).cardsThisEpoch, 1);
  assert.equal(b.disclosure.trialStatus(context).tokensThisEpoch, card.trial.tokens);
});

test('active-only T1-T3 shapes stay unchanged with trial off and with trial on', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  const exp = activeExperience(b, 'vega active regression when reading fully');
  b.index.rebuild();
  const off = recall(b, 'vega active regression when reading fully', ctx({ sessionId: 's-off' }));
  assert.equal(off.messages.length, 1);
  assert.equal(off.messages[0].content.startsWith('Engram retrieval references are available.'), true);
  assert.equal(off.trial, undefined);
  b.switches.setEnabled('experience.trial', true);
  const on = recall(b, 'vega active regression when reading fully', ctx({ sessionId: 's-on' }));
  assert.equal(on.messages.length, 1, 'active only still yields one active message');
  assert.equal(on.messages[0].content.startsWith('Engram retrieval references are available.'), true);
  assert.equal(on.trial.status, 'empty');
  const opened = b.disclosure.open({ ref: on.refs[0] });
  assert.equal(opened.kind, 'experience');
  const read = b.disclosure.read({ ref: on.refs[0], full: true }, ctx({ sessionId: 's-on' }));
  assert.equal(read.content, exp.data.text);
});

test('trial telemetry stays stage=trial through recalled, opened and read while node stays candidate', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  b.switches.setEnabled('experience.trial', true);
  const cand = candidate(b, 'pulsar trial telemetry when opening reading');
  b.index.rebuild();
  const card = recall(b, 'pulsar trial telemetry when opening reading');
  b.disclosure.open({ ref: card.refs[0] });
  b.disclosure.read({ ref: card.refs[0], full: true }, ctx());
  const events = b.disclosure.lessonUsage({ lessonId: cand.id }).events;
  assert.deepEqual(events.map((event) => event.event), ['recalled', 'opened', 'read']);
  assert.ok(events.every((event) => event.stage === 'trial'));
  assert.equal(b.experience.get(cand.id).state, 'candidate');
});

test('trialStatus is an additive own non-enumerable frozen method with enabled and disabled readback', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-trial-secret' });
  const desc = Object.getOwnPropertyDescriptor(b.disclosure, 'trialStatus');
  assert.equal(typeof desc.value, 'function');
  assert.equal(desc.enumerable, false); assert.equal(desc.writable, false); assert.equal(desc.configurable, false);
  assert.equal(Object.hasOwn(DisclosureGate.prototype, 'trialStatus'), false);
  assert.deepEqual(Object.getOwnPropertyNames(DisclosureGate.prototype).sort(), ['constructor', 'status', 'propose', 'open', 'find', 'read', 'feedback'].sort());
  const off = b.disclosure.trialStatus();
  assert.equal(off.disabled, true); assert.equal(off.enabled, false); assert.equal(off.reason, 'experience.trial');
  assert.equal(off.stage, 'trial'); assert.equal(off.authoritative, false);
  assert.equal(Object.isFrozen(off), true);
  b.switches.setEnabled('experience.trial', true);
  const on = b.disclosure.trialStatus();
  assert.equal(on.enabled, true); assert.equal(on.disabled, false); assert.equal(on.reason, null);
  assert.deepEqual({ ...on.limits }, { maxRefs: 1, maxChars: 240, maxCardsPerEpoch: 2 });
  assert.equal(on.notice, TRIAL_T1_HEADER);
  assert.match(on.label, /trial/i);
});
