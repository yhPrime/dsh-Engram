// M7.2c3 disclosure gate engram_feedback routing through ExperiencePack.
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

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c3-gate-'));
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
  await kernel.plugin(disclosureGatePlugin, { now: () => 1_800_000_000_000, secret: 'm72c3-gate-secret', provider: undefined }).whenReady();
  return { kernel, dir, switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'), experience: kernel.ctx.get('experiencePack'), memory: kernel.ctx.get('memoryPack'), writeGate: kernel.ctx.get('writeGate'), index: kernel.ctx.get('indexEngine'), disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE), contentFs: kernel.ctx.get('contentFs') };
}
function active(b, text, extra = {}) {
  const n = b.experience.capture({ text, conditions: ['tests'], scope: 'tests', ...extra });
  let current = b.writeGate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = b.writeGate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function refFor(b, node, query) {
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: query });
  const found = b.disclosure.find({ intent: query });
  const token = found.results.find((entry) => entry.kind === 'experience' && found.results.length > 0)?.ref;
  const tokenFromPropose = b.disclosure.propose(query).refs[0];
  return token ?? tokenFromPropose;
}
function rowKeys(row) { return Object.keys(row).sort(); }

test('experience lesson feedback routes through ExperiencePack.recordOutcome and returns the governance feedback row shape', async (t) => {
  const b = await boot(t);
  const node = active(b, 'feedbackRoutedToken always read the lesson');
  const ref = refFor(b, node, 'feedbackRoutedToken');
  const row = b.disclosure.feedback({ ref, outcome: 'helped', note: 'useful', actor: 'tester' });
  assert.deepEqual(rowKeys(row), ['actor', 'createdAt', 'id', 'nodeId', 'note', 'outcome']);
  assert.equal(row.nodeId, node.id); assert.equal(row.outcome, 'helped'); assert.equal(row.actor, 'tester'); assert.equal(row.note, 'useful');
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 1);
  assert.equal(b.experience.get(node.id).state, 'active');
  assert.equal(b.governance.listReviews({ nodeId: node.id }).length, 0, 'growth off by default: no automatic review');
});

test('hurt feedback on an active experience weakens it through the pack lifecycle', async (t) => {
  const b = await boot(t);
  const node = active(b, 'feedbackHurtToken always weaken on hurt');
  const ref = refFor(b, node, 'feedbackHurtToken');
  const row = b.disclosure.feedback({ ref, outcome: 'hurt', note: 'did not work' });
  assert.equal(row.outcome, 'hurt'); assert.equal(row.actor, 'disclosure-gate');
  const after = b.experience.get(node.id);
  assert.equal(after.state, 'weakened'); assert.equal(after.revision, node.revision + 1);
  const rev = b.graph.listRevisions(node.id).at(-1);
  assert.equal(rev.actor, 'disclosure-gate'); assert.equal(rev.reason, 'feedback:engram_feedback');
});

test('non-experience feedback keeps the original governance-only path', async (t) => {
  const b = await boot(t);
  const mem = b.memory.capture({ text: 'memoryFeedbackToken durable fact' });
  const promoted = b.memory.promote({ nodeId: mem.id, expectedRevision: mem.revision, reviewer: 'fixture' });
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'memoryFeedbackToken durable fact' });
  const ref = b.disclosure.propose('memoryFeedbackToken durable fact').refs[0];
  const row = b.disclosure.feedback({ ref, outcome: 'hurt', note: 'n' });
  assert.equal(row.nodeId, mem.id); assert.equal(row.actor, 'disclosure-gate');
  assert.equal(b.memory.get(mem.id).state, 'active');
  assert.equal(b.memory.get(mem.id).revision, promoted.revision);
  assert.equal(b.governance.listFeedback({ nodeId: mem.id }).length, 1);
});

test('isolated gate without an experiencePack keeps the legacy governance fallback', async (t) => {
  const b = await boot(t);
  const node = active(b, 'feedbackFallbackToken always fallback isolated');
  const isolated = new DisclosureGate({ switches: b.switches, graph: b.graph, index: b.index, governance: b.governance, contentFs: b.contentFs, now: () => 1_800_000_000_000, secret: 'isolated-secret' });
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'feedbackFallbackToken always fallback isolated' });
  const ref = isolated.propose('feedbackFallbackToken always fallback isolated').refs[0];
  const row = isolated.feedback({ ref, outcome: 'hurt' });
  assert.equal(row.nodeId, node.id); assert.equal(row.outcome, 'hurt');
  assert.equal(b.experience.get(node.id).state, 'active', 'no pack resolver means no lifecycle weakening');
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 1);
});

test('optional experiencePack resolver failures fall back safely to governance without weakening', async (t) => {
  const b = await boot(t);
  const node = active(b, 'feedbackResolverFailToken always fallback resolver');
  const broken = new DisclosureGate({ switches: b.switches, graph: b.graph, index: b.index, governance: b.governance, contentFs: b.contentFs, now: () => 1_800_000_000_000, secret: 'broken-resolver-secret', experiencePack: () => { throw new Error('pack unavailable'); } });
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'feedbackResolverFailToken always fallback resolver' });
  const ref = broken.propose('feedbackResolverFailToken always fallback resolver').refs[0];
  const row = broken.feedback({ ref, outcome: 'hurt' });
  assert.equal(row.outcome, 'hurt'); assert.equal(row.actor, 'disclosure-gate');
  assert.equal(b.experience.get(node.id).state, 'active');
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 1);
});

test('explicit gate feedback still reaches growth through the pack when growth is on, and is not required for automatic growth', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  b.switches.setEnabled('experience.trial', true);
  const node = b.experience.capture({ text: 'feedbackGrowthToken always grow through pack', conditions: ['tests'], scope: 'tests' });
  for (const key of ['g1', 'g2']) {
    const source = b.governance.addSource({ kind: 'conversation', uri: 'gate://' + key });
    b.experience.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: key, excerpt: 'support ' + key });
  }
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'feedbackGrowthToken always grow through pack' });
  const card = b.disclosure.semanticCard({ sessionId: 'gate-growth-session', turnId: 'turn-1', contextEpoch: 'epoch-1' });
  assert.equal(card.status, 'ok');
  const ref = card.refs[0];
  assert.ok(ref);
  b.disclosure.feedback({ ref, outcome: 'helped', actor: 'explicit-user-tool' });
  assert.equal(b.experience.get(node.id).state, 'active');
  const reviews = b.governance.listReviews({ nodeId: node.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].reviewer, 'experience-growth:experience-growth-v1');
  assert.equal(reviews[0].reviewer.startsWith('experience-growth:'), true);
  assert.equal(reviews.some((row) => row.reviewer === 'explicit-user-tool'), false);
});
