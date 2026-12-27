// M6-3: additive, in-memory delivered/adopted metadata only; prepared/observed/retained never refund.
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
import { DisclosureGate, DisclosureGateError, DISCLOSURE_GATE_SERVICE, disclosureGatePlugin } from '../src/index.js';

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m63-lifecycle-'));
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
  return { kernel, disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE), memory: kernel.ctx.get('memoryPack'), index: kernel.ctx.get('indexEngine') };
}
function activeMemory(b, text) { const n = b.memory.capture({ text }); return b.memory.promote({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' }); }
function ctx(epoch = 'epoch-1', sessionId = 'm63-session') { return { sessionId, turnId: 'turn-1', contextEpoch: epoch }; }
function signedCard(b, context, query) {
  const text = query + ' zanzibarprotocol m63';
  activeMemory(b, text); b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text });
  return b.disclosure.semanticCard(context);
}
const ZERO = { version: 'semantic-card-lifecycle-v1', preparedCards: 0, deliveredCards: 0, adoptedCards: 0, deliveredMessages: 0, adoptedMessages: 0 };

test('M6-3 gate surface: four non-enumerable frozen own methods, six frozen prototype methods, zero-read metadata', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm63-surface-secret' });
  const names = ['bindSemanticCardMessages', 'recordSemanticCardDelivered', 'recordSemanticCardAdopted', 'semanticLifecycleStatus'];
  for (const name of names) {
    const desc = Object.getOwnPropertyDescriptor(b.disclosure, name);
    assert.equal(typeof desc.value, 'function'); assert.equal(desc.enumerable, false); assert.equal(desc.writable, false); assert.equal(desc.configurable, false);
    assert.equal(Object.hasOwn(DisclosureGate.prototype, name), false);
  }
  assert.deepEqual(Object.getOwnPropertyNames(DisclosureGate.prototype).sort(), ['constructor', 'status', 'propose', 'open', 'find', 'read', 'feedback'].sort());
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, ZERO);
  assert.equal(Object.isFrozen(b.disclosure.semanticLifecycleStatus()), true);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(ctx()) }, ZERO);
  assert.throws(() => b.disclosure.semanticLifecycleStatus({ sessionId: '' }), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_INVALID');
  assert.equal(b.disclosure.bindSemanticCardMessages('unknown-card', ['m1']), false);
  assert.equal(b.disclosure.recordSemanticCardDelivered('m1'), false);
  assert.equal(b.disclosure.recordSemanticCardAdopted('m1'), false);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, ZERO);
  assert.deepEqual(Object.getOwnPropertyNames(b.disclosure).sort(), ['bindSemanticCardMessages', 'budgetStatus', 'lessonUsage', 'recordSemanticCardAdopted', 'recordSemanticCardDelivered', 'resolveRuleRecall', 'ruleRecallAudit', 'ruleRecallStatus', 'semanticCard', 'semanticLifecycleStatus', 'trialStatus'].sort());
});

test('M6-3 prepared -> delivered/adopted is exact-id, idempotent, additive, context-scoped and never refunds or re-emits', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm63-transitions-secret' });
  const c1 = ctx('epoch-1'); const c2 = ctx('epoch-2');
  const card1 = signedCard(b, c1, 'quokka m63 lifecycle');
  assert.equal(card1.status, 'ok'); assert.match(card1.cardId, /^[0-9a-f]{64}$/);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, { ...ZERO, preparedCards: 1 });
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(c1) }, { ...ZERO, preparedCards: 1 });
  const beforeLifecycle = b.disclosure.budgetStatus(c1);
  for (const [id, ids] of [['', ['m1']], [card1.cardId, []], [card1.cardId, null], [card1.cardId, ['m1', 'm1']], [card1.cardId, ['m1', '']], [card1.cardId, ['m1', 7]], [card1.cardId, ['m1', 'bad\nid']]]) {
    assert.equal(b.disclosure.bindSemanticCardMessages(id, ids), false);
  }
  assert.equal(b.disclosure.recordSemanticCardDelivered('not-bound'), false);
  assert.equal(b.disclosure.recordSemanticCardAdopted('not-bound'), false);
  assert.equal(b.disclosure.bindSemanticCardMessages(card1.cardId, ['msg-1', 'msg-2']), true);
  assert.equal(b.disclosure.bindSemanticCardMessages(card1.cardId, ['msg-1', 'msg-2']), true, 'same binding is idempotent');
  assert.equal(b.disclosure.bindSemanticCardMessages(card1.cardId, ['msg-1', 'msg-3']), false, 'bound card cannot be rebound or extended');
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(c1) }, { ...ZERO, preparedCards: 1 });
  assert.deepEqual(b.disclosure.budgetStatus(c1), beforeLifecycle, 'binding is metadata-only');

  const card2 = signedCard(b, c2, 'quokka m63 lifecycle');
  assert.equal(card2.status, 'ok'); assert.equal(card2.cardId, card1.cardId, 'card identity is deterministic across epochs');
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, { ...ZERO, preparedCards: 2 });
  assert.equal(b.disclosure.bindSemanticCardMessages(card2.cardId, ['msg-1']), false, 'message id cannot be reused by another prepared card');
  assert.equal(b.disclosure.bindSemanticCardMessages(card2.cardId, ['msg-3']), true);
  const beforeStages = b.disclosure.budgetStatus(c1); const beforeStages2 = b.disclosure.budgetStatus(c2);

  assert.equal(b.disclosure.recordSemanticCardDelivered('msg-1'), true);
  assert.equal(b.disclosure.recordSemanticCardDelivered('msg-1'), false, 'repeat delivery is not counted twice');
  assert.equal(b.disclosure.recordSemanticCardDelivered('msg-3'), true);
  assert.equal(b.disclosure.recordSemanticCardAdopted('msg-2'), true);
  assert.equal(b.disclosure.recordSemanticCardAdopted('msg-2'), false);
  assert.equal(b.disclosure.recordSemanticCardAdopted('msg-1'), true);
  assert.equal(b.disclosure.recordSemanticCardDelivered(card1.cardId), false, 'cardId is not a message id');
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, { version: 'semantic-card-lifecycle-v1', preparedCards: 2, deliveredCards: 2, adoptedCards: 1, deliveredMessages: 2, adoptedMessages: 2 });
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(c1) }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 1, adoptedCards: 1, deliveredMessages: 1, adoptedMessages: 2 });
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(c2) }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 1, adoptedCards: 0, deliveredMessages: 1, adoptedMessages: 0 });
  assert.deepEqual(b.disclosure.budgetStatus(c1), beforeStages, 'stages never change retained/observed/limits');
  assert.deepEqual(b.disclosure.budgetStatus(c2), beforeStages2);

  assert.equal(b.disclosure.semanticCard(c1).status, 'suppressed');
  assert.deepEqual(b.disclosure.budgetStatus(c1), beforeStages, 'delivered/adopted material is still observed and is not re-emitted or refunded');
  assert.equal(b.disclosure.semanticCard(c2).status, 'suppressed');
  assert.deepEqual(b.disclosure.budgetStatus(c2), beforeStages2);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, { version: 'semantic-card-lifecycle-v1', preparedCards: 2, deliveredCards: 2, adoptedCards: 1, deliveredMessages: 2, adoptedMessages: 2 });
});

test('M6-3 metadata follows the bounded LRU session cap; suppressed cards are never prepared and old ids become unknown', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm63-lru-secret', recallBudget: { maxSessions: 1 } });
  const a = ctx('epoch-a', 'session-a'); const c = ctx('epoch-c', 'session-c');
  const first = signedCard(b, a, 'quokka m63 lru');
  assert.equal(first.status, 'ok'); assert.equal(b.disclosure.bindSemanticCardMessages(first.cardId, ['lru-msg-a']), true);
  assert.equal(b.disclosure.recordSemanticCardDelivered('lru-msg-a'), true); assert.equal(b.disclosure.recordSemanticCardAdopted('lru-msg-a'), true);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(a) }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 1, adoptedCards: 1, deliveredMessages: 1, adoptedMessages: 1 });
  const second = signedCard(b, c, 'quokka m63 lru');
  assert.equal(second.status, 'ok'); assert.equal(b.disclosure.bindSemanticCardMessages(second.cardId, ['lru-msg-c']), true);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus() }, { ...ZERO, preparedCards: 1 });
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(a) }, ZERO);
  assert.equal(b.disclosure.recordSemanticCardDelivered('lru-msg-a'), false);
  assert.equal(b.disclosure.recordSemanticCardAdopted('lru-msg-a'), false);
  assert.equal(b.disclosure.recordSemanticCardDelivered('lru-msg-c'), true);
  assert.deepEqual({ ...b.disclosure.semanticLifecycleStatus(c) }, { version: 'semantic-card-lifecycle-v1', preparedCards: 1, deliveredCards: 1, adoptedCards: 0, deliveredMessages: 1, adoptedMessages: 0 });

  const tight = await boot(t, { now: () => 1_800_000_000_000, secret: 'm63-tight-secret', recallBudget: { autoNewPerStep: 1 } });
  const suppressed = signedCard(tight, ctx(), 'quokka m63 suppressed');
  assert.equal(suppressed.status, 'suppressed'); assert.equal(suppressed.code, 'DISCLOSURE_BUDGET_EXCEEDED');
  assert.deepEqual({ ...tight.disclosure.semanticLifecycleStatus() }, ZERO);
  assert.equal(tight.disclosure.bindSemanticCardMessages(suppressed.cardId ?? 'none', ['nope']), false);
});
