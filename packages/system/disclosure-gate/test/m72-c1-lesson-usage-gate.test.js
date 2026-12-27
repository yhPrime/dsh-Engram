// M7.2c1 disclosure gate usage telemetry tests (recalled/opened/read, trial, privacy, disabled).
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

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c1-gate-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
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
  return { kernel, root, writeGate: kernel.ctx.get('writeGate'), switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'), experience: kernel.ctx.get('experiencePack'), index: kernel.ctx.get('indexEngine'), disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE), store: kernel.ctx.get('sqliteStore') };
}
function activeExperience(b, text, extra = {}) {
  const n = b.experience.capture({ text, ...extra });
  let current = b.writeGate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = b.writeGate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function ctx(overrides = {}) { return { sessionId: 'usage-session', turnId: 'turn-1', contextEpoch: 'epoch-1', ...overrides }; }
function recall(b, query, context = ctx()) {
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: query });
  const card = b.disclosure.semanticCard(context);
  assert.equal(card.status, 'ok');
  assert.equal(card.injected, true);
  return card;
}

test('T1 candidate formation writes recalled immediately without requiring open or injection confirmation', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'quasar recall practice when checking telemetry', { title: 'Quasar practice', scope: 'tests' });
  b.index.rebuild();
  const card = recall(b, 'quasar recall practice when checking telemetry');
  assert.ok(card.refs.length >= 1);
  const listed = b.disclosure.lessonUsage({ lessonId: exp.id });
  assert.equal(listed.disabled, false);
  const recalled = listed.events.filter((event) => event.event === 'recalled');
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0].lessonId, exp.id);
  assert.equal(recalled[0].sessionId, 'usage-session');
  assert.equal(recalled[0].epoch, 'epoch-1');
  assert.equal(recalled[0].stage, 'active');
  assert.equal(recalled[0].meta.tier, 1);
  assert.match(recalled[0].sourceRefHash, /^[0-9a-f]{64}$/);
  assert.equal(b.switches.isEnabled('experience.telemetry'), true);
});

test('T2 open writes opened and T3 full read writes read against the same recalled session and epoch', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'nebula open and read practice when verifying', { title: 'Nebula', scope: 'tests' });
  b.index.rebuild();
  const card = recall(b, 'nebula open and read practice when verifying');
  const token = card.refs[0];
  const opened = b.disclosure.open({ ref: token });
  assert.equal(opened.tier, 2); assert.equal(opened.kind, 'experience');
  const read = b.disclosure.read({ ref: token, full: true }, ctx());
  assert.equal(read.tier, 3);
  const listed = b.disclosure.lessonUsage({ lessonId: exp.id });
  const events = listed.events.map((event) => event.event);
  assert.deepEqual(events, ['recalled', 'opened', 'read']);
  for (const event of listed.events) {
    assert.equal(event.lessonId, exp.id);
    assert.equal(event.sessionId, 'usage-session');
    assert.equal(event.epoch, 'epoch-1');
    assert.equal(event.stage, 'active');
  }
  assert.equal(listed.events.find((event) => event.event === 'opened').meta.tier, 2);
  assert.equal(listed.events.find((event) => event.event === 'read').meta.tier, 3);
  assert.equal(typeof listed.events.find((event) => event.event === 'read').meta.length, 'number');
});

test('usage dedupe is lesson x session x epoch x stage x event; epoch changes create a new recalled row', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const exp = activeExperience(b, 'pulsar dedupe practice when checking epochs', { title: 'Pulsar', scope: 'tests' });
  b.index.rebuild();
  const first = recall(b, 'pulsar dedupe practice when checking epochs', ctx({ contextEpoch: 'epoch-1' }));
  const ledger = b.kernel.ctx.get('experienceTelemetry');
  const recalledEvent = b.disclosure.lessonUsage({ lessonId: exp.id, event: 'recalled' }).events[0];
  const duplicate = ledger.append(recalledEvent);
  assert.equal(duplicate.appended, false);
  assert.equal(duplicate.duplicate, true);
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'pulsar dedupe practice when checking epochs' });
  const secondEpoch = b.disclosure.semanticCard(ctx({ contextEpoch: 'epoch-2' }));
  assert.equal(secondEpoch.status, 'ok');
  b.disclosure.open({ ref: first.refs[0] });
  b.disclosure.open({ ref: first.refs[0] });
  b.disclosure.read({ ref: first.refs[0], full: true }, ctx({ contextEpoch: 'epoch-1' }));
  b.disclosure.read({ ref: first.refs[0], full: true }, ctx({ contextEpoch: 'epoch-1' }));
  const listed = b.disclosure.lessonUsage({ lessonId: exp.id });
  const recalled = listed.events.filter((event) => event.event === 'recalled');
  assert.equal(recalled.length, 2);
  assert.deepEqual(recalled.map((event) => event.epoch).sort(), ['epoch-1', 'epoch-2']);
  assert.equal(listed.events.filter((event) => event.event === 'opened').length, 1);
  assert.equal(listed.events.filter((event) => event.event === 'read').length, 1);
});

test('trial candidates are recalled only when experience.trial is on, stay candidate and use stage trial', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const candidate = b.experience.capture({ text: 'trial quokka observation when testing recall', title: 'Trial quokka', scope: 'tests' });
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'trial quokka observation when testing recall' });
  const hidden = b.disclosure.semanticCard(ctx());
  assert.notEqual(hidden.status, 'ok', 'trial off keeps candidate out of T1');
  assert.equal(b.disclosure.lessonUsage({ lessonId: candidate.id }).events.length, 0);
  b.switches.setEnabled('experience.trial', true);
  const card = b.disclosure.semanticCard(ctx());
  assert.equal(card.status, 'ok');
  assert.ok(card.materials.some((item) => item.nodeId === candidate.id));
  assert.equal(b.experience.get(candidate.id).state, 'candidate', 'trial is not activation authority');
  const listed = b.disclosure.lessonUsage({ lessonId: candidate.id });
  assert.equal(listed.events.length, 1);
  assert.equal(listed.events[0].event, 'recalled');
  assert.equal(listed.events[0].stage, 'trial');
  b.disclosure.open({ ref: card.refs[0] });
  const after = b.disclosure.lessonUsage({ lessonId: candidate.id });
  assert.ok(after.events.some((event) => event.event === 'opened' && event.stage === 'trial'));
  assert.equal(b.experience.get(candidate.id).state, 'candidate');
});

test('telemetry switch off stops writes before anything happens and reads back the disabled shape', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  assert.equal(b.switches.isEnabled('experience.telemetry'), false, 'default false');
  const exp = activeExperience(b, 'off switch practice when checking recall', { title: 'Off switch', scope: 'tests' });
  b.index.rebuild();
  const card = recall(b, 'off switch practice when checking recall');
  b.disclosure.open({ ref: card.refs[0] });
  b.disclosure.read({ ref: card.refs[0], full: true }, ctx());
  const disabled = b.disclosure.lessonUsage({ lessonId: exp.id });
  assert.deepEqual(Object.keys(disabled).sort(), ['disabled', 'events', 'reason']);
  assert.equal(disabled.disabled, true);
  assert.equal(disabled.reason, 'experience.telemetry');
  assert.deepEqual(disabled.events, []);
  const table = b.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'experience_usage_events'");
  assert.equal(table, undefined, 'disabled telemetry never creates or writes the usage table');
});

test('telemetry stores no prompt, answer, body text, token or confidence', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const body = 'SIRIUS-BODY-SECRET always check hashes before deleting';
  const prompt = 'SIRIUS-PROMPT-SECRET check hashes before deleting';
  const exp = activeExperience(b, body, { title: 'SIRIUS-TITLE-SECRET', scope: 'tests' });
  b.index.rebuild();
  const card = recall(b, prompt);
  b.disclosure.open({ ref: card.refs[0] });
  const read = b.disclosure.read({ ref: card.refs[0], full: true }, ctx());
  assert.equal(read.content, body);
  const listed = b.disclosure.lessonUsage({ lessonId: exp.id });
  assert.ok(listed.events.length >= 3);
  const serialized = JSON.stringify(listed.events);
  for (const forbidden of ['SIRIUS-BODY-SECRET', 'SIRIUS-PROMPT-SECRET', 'SIRIUS-TITLE-SECRET', 'confidence', '"prompt"', '"answer"', '"tokens"']) {
    assert.equal(serialized.includes(forbidden), false, 'forbidden stored: ' + forbidden);
  }
  for (const event of listed.events) {
    assert.deepEqual(Object.keys(event).sort(), ['epoch', 'event', 'evidenceHash', 'lessonId', 'meta', 'occurredAt', 'schemaVersion', 'sessionId', 'sourceKind', 'sourceRefHash', 'stage'].sort());
    assert.match(event.sourceRefHash, /^[0-9a-f]{64}$/);
    assert.equal(typeof event.sourceKind, 'string');
  }
});

test('T1-T3 shapes, refs, metadata and read regression stay unchanged with telemetry on', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const body = 'vega-regression-body read me fully when verifying';
  const exp = activeExperience(b, body, { title: 'Vega regression', scope: 'tests', conditions: ['tests'] });
  b.index.rebuild();
  const card = recall(b, 'vega-regression-body read me fully when verifying');
  assert.equal(card.tier, 1);
  assert.equal(card.messages.length, 1);
  assert.equal(card.messages[0].content.includes('vega-regression-body'), false, 'T1 has refs only, no body');
  assert.equal(card.messages[0].content.includes(body), false);
  const opened = b.disclosure.open({ ref: card.refs[0] });
  assert.deepEqual(Object.keys(opened.metadata).sort(), ['conditions', 'kind', 'tags']);
  const read = b.disclosure.read({ ref: card.refs[0], full: true }, ctx());
  assert.equal(read.content, body);
  assert.equal(read.tier, 3);
  assert.equal(b.disclosure.feedback({ ref: card.refs[0], outcome: 'neutral' }).nodeId, exp.id);
  assert.deepEqual(Object.getOwnPropertyNames(DisclosureGate.prototype).sort(), ['constructor', 'status', 'propose', 'open', 'find', 'read', 'feedback'].sort());
  const descriptor = Object.getOwnPropertyDescriptor(b.disclosure, 'lessonUsage');
  assert.ok(descriptor); assert.equal(descriptor.enumerable, false); assert.equal(descriptor.writable, false);
});

test('active and trial stages share one append-only ledger but remain separate rows', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c1-gate-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  b.switches.setEnabled('experience.trial', true);
  const active = activeExperience(b, 'lyra shared ledger practice when active', { title: 'Lyra active', scope: 'tests' });
  const candidate = b.experience.capture({ text: 'lyra shared ledger practice when active trial', title: 'Lyra trial', scope: 'tests' });
  b.index.rebuild();
  const card = recall(b, 'lyra shared ledger practice when active');
  const activeRows = b.disclosure.lessonUsage({ lessonId: active.id }).events;
  const trialRows = b.disclosure.lessonUsage({ lessonId: candidate.id }).events;
  assert.equal(activeRows.length, 1); assert.equal(activeRows[0].stage, 'active');
  assert.equal(trialRows.length, 1); assert.equal(trialRows[0].stage, 'trial');
  assert.ok(b.disclosure.lessonUsage({ sessionId: 'usage-session' }).events.length >= 1);
  assert.ok(card.materials.some((item) => item.nodeId === active.id));
  assert.equal(b.experience.get(candidate.id).state, 'candidate');
  assert.equal(b.experience.get(active.id).state, 'active');
  assert.equal(b.switches.isEnabled('experience.trial'), true);
  const store = b.store;
  const rows = store.all('SELECT lesson_id, stage FROM experience_usage_events ORDER BY rowid ASC');
  assert.ok(rows.some((row) => row.lesson_id === active.id && row.stage === 'active'));
  assert.ok(rows.some((row) => row.lesson_id === candidate.id && row.stage === 'trial'));
  assert.throws(() => store.run('DELETE FROM experience_usage_events'), /append-only/);
});
