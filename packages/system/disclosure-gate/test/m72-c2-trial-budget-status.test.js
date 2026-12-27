// M7.2c2 trial policy, independent budget and status readback tests.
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
import { DISCLOSURE_GATE_SERVICE, disclosureGatePlugin, EXPERIENCE_TRIAL_DEFAULTS, normalizeExperienceTrialOptions, experienceTrialEligibility } from '../src/index.js';

async function boot(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c2-budget-'));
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
function ctx(overrides = {}) { return { sessionId: 'budget-session', turnId: 'turn-1', contextEpoch: 'epoch-1', ...overrides }; }
function candidate(b, text, extra = {}) {
  const node = b.experience.capture({ text, title: extra.title ?? 'Budget candidate', scope: extra.scope ?? 'tests', conditions: extra.conditions ?? ['tests'] });
  if (extra.support !== false) {
    const source = b.governance.addSource({ kind: 'conversation', uri: 'budget://' + node.id });
    b.experience.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: source.id, excerpt: text });
  }
  return node;
}
function recall(b, query, context = ctx()) {
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: query });
  return b.disclosure.semanticCard(context);
}

test('normalizeExperienceTrialOptions defaults to maxRefs1/maxChars240/maxCardsPerEpoch2 and rejects invalid options', () => {
  assert.deepEqual({ ...EXPERIENCE_TRIAL_DEFAULTS }, { maxRefs: 1, maxChars: 240, maxCardsPerEpoch: 2 });
  assert.deepEqual({ ...normalizeExperienceTrialOptions() }, { maxRefs: 1, maxChars: 240, maxCardsPerEpoch: 2 });
  assert.deepEqual({ ...normalizeExperienceTrialOptions({ maxRefs: 2 }) }, { maxRefs: 2, maxChars: 240, maxCardsPerEpoch: 2 });
  assert.throws(() => normalizeExperienceTrialOptions({ maxRefs: 0 }), TypeError);
  assert.throws(() => normalizeExperienceTrialOptions({ maxChars: 601 }), TypeError);
  assert.throws(() => normalizeExperienceTrialOptions({ unknown: 1 }), TypeError);
  assert.throws(() => normalizeExperienceTrialOptions(null), TypeError);
});

test('pure trial eligibility requires support, conditions, scope and no unresolved contradictions', () => {
  const node = { id: 'pure-1', state: 'candidate', data: { text: 'When pure testing, always check scope.', scope: 'tests', conditions: ['tests'] } };
  const good = experienceTrialEligibility({ node, evidence: [{ stance: 'supports', independenceKey: 'k1' }] });
  assert.equal(good.eligible, true); assert.equal(good.stage, 'trial'); assert.equal(good.authoritative, false);
  assert.ok(experienceTrialEligibility({ node, evidence: [] }).reasons.includes('missing-independent-support'));
  assert.ok(experienceTrialEligibility({ node, evidence: [{ stance: 'supports', independenceKey: 'k1' }], contradictions: [{ id: 'c1' }] }).reasons.includes('unresolved-contradictions'));
  assert.ok(experienceTrialEligibility({ node: { ...node, data: { ...node.data, scope: '' } }, evidence: [{ stance: 'supports', independenceKey: 'k1' }] }).reasons.includes('missing-scope'));
  assert.ok(experienceTrialEligibility({ node: { ...node, data: { ...node.data, conditions: [] } }, evidence: [{ stance: 'supports', independenceKey: 'k1' }] }).reasons.includes('missing-conditions'));
  assert.ok(experienceTrialEligibility({ node: { ...node, state: 'active' }, evidence: [{ stance: 'supports', independenceKey: 'k1' }] }).reasons.includes('not-candidate'));
});

test('trial maxRefs caps the trial block at one ref while active results remain separate', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-budget-secret' });
  b.switches.setEnabled('experience.trial', true);
  candidate(b, 'quasar quota first when observing caps', { title: 'Quota one' });
  candidate(b, 'quasar quota second when observing caps', { title: 'Quota two' });
  b.index.rebuild();
  const card = recall(b, 'quasar quota observing caps');
  assert.equal(card.status, 'ok');
  assert.equal(card.trial.materials.length, 1);
  assert.equal(card.trial.refs.length, 1);
  assert.equal(card.trial.budget.maxRefs, 1);
});

test('trial maxChars suppresses a trial card that exceeds the 240-char default independent budget', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-budget-secret', trial: { maxChars: 10 } });
  b.switches.setEnabled('experience.trial', true);
  b.switches.setEnabled('experience.telemetry', true);
  const cand = candidate(b, 'delphi tiny trial budget when testing chars');
  b.index.rebuild();
  const card = recall(b, 'delphi tiny trial budget testing chars');
  assert.equal(card.status, 'suppressed');
  assert.equal(card.reason, 'budget_exhausted');
  assert.equal(b.experience.get(cand.id).state, 'candidate');
  assert.equal(b.disclosure.lessonUsage({ lessonId: cand.id }).events.length, 0, 'suppressed trial is not recalled');
});

test('trial allows two cards per session and epoch then suppresses the third; a new epoch resets the bucket', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-budget-secret' });
  b.switches.setEnabled('experience.trial', true);
  candidate(b, 'alpha trial quota one when testing epochs', { title: 'Alpha' });
  candidate(b, 'beta trial quota two when testing epochs', { title: 'Beta' });
  candidate(b, 'gamma trial quota three when testing epochs', { title: 'Gamma' });
  b.index.rebuild();
  const context = ctx({ sessionId: 'quota-session' });
  assert.equal(recall(b, 'alpha trial quota one when testing epochs', context).status, 'ok');
  assert.equal(recall(b, 'beta trial quota two when testing epochs', context).status, 'ok');
  const third = recall(b, 'gamma trial quota three when testing epochs', context);
  assert.notEqual(third.status, 'ok');
  assert.equal(b.disclosure.trialStatus(context).cardsThisEpoch, 2);
  assert.equal(b.disclosure.trialStatus(context).remainingThisEpoch, 0);
  const nextEpoch = recall(b, 'alpha trial quota one when testing epochs', ctx({ sessionId: 'quota-session', contextEpoch: 'epoch-2' }));
  assert.equal(nextEpoch.status, 'ok');
  assert.equal(b.disclosure.trialStatus(ctx({ sessionId: 'quota-session', contextEpoch: 'epoch-2' })).cardsThisEpoch, 1);
});

test('new session gets its own trial budget and active auto budget stays untouched', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-budget-secret' });
  b.switches.setEnabled('experience.trial', true);
  candidate(b, 'orion session budget one when testing isolation', { title: 'Orion' });
  b.index.rebuild();
  assert.equal(recall(b, 'orion session budget isolation', ctx({ sessionId: 'session-a' })).status, 'ok');
  assert.equal(recall(b, 'orion session budget isolation', ctx({ sessionId: 'session-b' })).status, 'ok');
  assert.equal(b.disclosure.trialStatus(ctx({ sessionId: 'session-a' })).cardsThisEpoch, 1);
  assert.equal(b.disclosure.trialStatus(ctx({ sessionId: 'session-b' })).cardsThisEpoch, 1);
  for (const sessionId of ['session-a', 'session-b']) {
    const budget = b.disclosure.budgetStatus(ctx({ sessionId }));
    assert.equal(budget.auto.tokensThisTurn, 0);
    assert.equal(budget.auto.cardsThisTurn, 0);
  }
});

test('trialStatus reports disabled exactly when off, includes contextual usage when on, and trial open/read stay stage trial', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm72c2-budget-secret' });
  b.switches.setEnabled('experience.telemetry', true);
  const off = b.disclosure.trialStatus(ctx());
  assert.equal(off.disabled, true); assert.equal(off.enabled, false); assert.equal(off.reason, 'experience.trial');
  assert.equal(off.cardsThisEpoch, 0); assert.equal(off.remainingThisEpoch, 0);
  b.switches.setEnabled('experience.trial', true);
  const cand = candidate(b, 'sirius trial open read stage when observing');
  b.index.rebuild();
  const card = recall(b, 'Budget candidate sirius trial open read stage when observing');
  b.disclosure.open({ ref: card.refs[0] });
  b.disclosure.read({ ref: card.refs[0], full: true }, ctx());
  const on = b.disclosure.trialStatus(ctx());
  assert.equal(on.enabled, true); assert.equal(on.disabled, false);
  assert.equal(on.cardsThisEpoch, 1); assert.equal(on.remainingThisEpoch, 1);
  const events = b.disclosure.lessonUsage({ lessonId: cand.id }).events;
  assert.ok(events.some((event) => event.event === 'opened' && event.stage === 'trial'));
  assert.ok(events.some((event) => event.event === 'read' && event.stage === 'trial'));
  b.switches.setEnabled('experience.trial', false);
  assert.equal(b.disclosure.trialStatus(ctx()).disabled, true);
});
