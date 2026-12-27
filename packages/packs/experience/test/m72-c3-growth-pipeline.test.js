// M7.2c3 experience.growth gate and zero-click growth pipeline tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { ExperiencePackError, EXPERIENCE_PACK_SERVICE, EXPERIENCE_SWITCHES, experiencePackPlugin } from '../src/index.js';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c3-growth-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  return { kernel, switches: kernel.ctx.get('featureSwitches'), experience: kernel.ctx.get(EXPERIENCE_PACK_SERVICE), governance: kernel.ctx.get('governance'), graph: kernel.ctx.get('gamGraph') };
}
const BASE = { conditions: ['tests'], scope: 'tests', title: 'Growth lesson' };
function supports(b, node, keys = ['k1', 'k2']) {
  for (const key of keys) {
    const source = b.governance.addSource({ kind: 'conversation', uri: 'growth://' + key + ':' + node.id });
    b.experience.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: key, excerpt: 'observed support ' + key });
  }
}
function growthReviews(b, nodeId) {
  return b.governance.listReviews({ nodeId }).filter((row) => typeof row.reviewer === 'string' && row.reviewer.startsWith('experience-growth:')).map((row) => row);
}

test('experience.growth switch is default false and blocks automatic recomputation even when telemetry/trial are on', async (t) => {
  const b = await boot(t);
  assert.equal(EXPERIENCE_SWITCHES.find((entry) => entry.id === 'experience.growth').default, false);
  assert.equal(b.switches.isEnabled('experience.growth'), false);
  b.switches.setEnabled('experience.telemetry', true);
  b.switches.setEnabled('experience.trial', true);
  const node = b.experience.capture({ ...BASE, text: 'When growth is off, always stay candidate.' });
  supports(b, node);
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.experience.get(node.id).state, 'candidate');
  assert.equal(growthReviews(b, node.id).length, 0);
  assert.equal(b.graph.listRevisions(node.id).length, 1);
});

test('growth on closes the zero-click loop: 2 independent supports + 1 real helped auto verify then activate', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const node = b.experience.capture({ ...BASE, text: 'When growth is on, always promote this transferable practice.' });
  supports(b, node);
  assert.equal(b.experience.get(node.id).state, 'candidate', 'supports without outcome hold at candidate');
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  const active = b.experience.get(node.id);
  assert.equal(active.state, 'active');
  assert.equal(active.revision, 3);
  const reviews = growthReviews(b, node.id);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].decision, 'approve');
  const revs = b.graph.listRevisions(node.id);
  assert.equal(revs.at(-1).actor, 'experience-growth:experience-growth-v1');
  assert.equal(revs.at(-2).actor, 'experience-growth:experience-growth-v1');
  assert.equal(revs.some((row) => row.actor === 'human' || row.actor === 'alice'), false);
});

test('growth threshold requires both supports and real outcome: one of either keeps candidate', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const oneSupport = b.experience.capture({ ...BASE, text: 'When testing one support, always keep candidate.' });
  supports(b, oneSupport, ['only']);
  b.experience.recordOutcome({ nodeId: oneSupport.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.experience.get(oneSupport.id).state, 'candidate');
  const noOutcome = b.experience.capture({ ...BASE, text: 'When testing no outcome, always keep candidate.' });
  supports(b, noOutcome, ['a', 'b']);
  assert.equal(b.experience.get(noOutcome.id).state, 'candidate');
  const neutral = b.experience.capture({ ...BASE, text: 'When testing neutral, always keep candidate.' });
  supports(b, neutral, ['c', 'd']);
  b.experience.recordOutcome({ nodeId: neutral.id, outcome: 'neutral', actor: 'observer' });
  assert.equal(b.experience.get(neutral.id).state, 'candidate');
  assert.equal(growthReviews(b, oneSupport.id).length + growthReviews(b, noOutcome.id).length + growthReviews(b, neutral.id).length, 0);
});

test('duplicate restatements with the same independenceKey count as one source', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const node = b.experience.capture({ ...BASE, text: 'When restating, always dedupe this practice.' });
  supports(b, node, ['same', 'same', 'same']);
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.experience.get(node.id).state, 'candidate');
  assert.equal(b.governance.listEvidence({ nodeId: node.id }).length, 3);
});

test('unresolved contradiction blocks automatic promotion and writes no approve review', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const node = b.experience.capture({ ...BASE, text: 'When contradicted, always stay candidate.' });
  supports(b, node, ['s1', 's2']);
  b.experience.attachEvidence({ nodeId: node.id, sourceId: b.governance.addSource({ kind: 'conversation', uri: 'growth://contra' }).id, stance: 'contradicts', independenceKey: 'contra', excerpt: 'conflicts' });
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.experience.get(node.id).state, 'candidate');
  assert.equal(growthReviews(b, node.id).length, 0);
});

test('recomputation is idempotent: repeated outcomes and explicit applyGrowth never duplicate reviews or revisions', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const node = b.experience.capture({ ...BASE, text: 'When recomputing, always remain idempotent.' });
  supports(b, node);
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  const first = b.experience.get(node.id);
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  const second = b.experience.get(node.id);
  assert.equal(second.state, 'active'); assert.equal(second.revision, first.revision, 'already-active growth is a no-op');
  const applied = b.experience.applyGrowth({ nodeId: node.id });
  assert.equal(applied.decision, 'hold');
  assert.equal(growthReviews(b, node.id).length, 1);
  assert.equal(b.graph.listRevisions(node.id).length, 3);
});

test('real hurt on an active experience weakens it while growth remains enabled', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const node = b.experience.capture({ ...BASE, text: 'When hurt occurs, always weaken active experience.' });
  supports(b, node);
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.experience.get(node.id).state, 'active');
  const hurt = b.experience.recordOutcome({ nodeId: node.id, outcome: 'hurt', actor: 'observer', note: 'real hurt' });
  assert.equal(hurt.node.state, 'weakened');
  assert.equal(b.experience.get(node.id).state, 'weakened');
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).filter((row) => row.outcome === 'hurt').length, 1);
});

test('explicit applyGrowth remains an internal diagnostic strategy entry when the automatic switch is off', async (t) => {
  const b = await boot(t);
  assert.equal(b.switches.isEnabled('experience.growth'), false);
  const node = b.experience.capture({ ...BASE, text: 'When diagnosing, always allow explicit growth evaluation.' });
  supports(b, node);
  b.experience.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.experience.get(node.id).state, 'candidate');
  const result = b.experience.applyGrowth({ nodeId: node.id });
  assert.equal(result.decision, 'activate');
  assert.equal(b.experience.get(node.id).state, 'active');
  assert.equal(result.actor, 'experience-growth:experience-growth-v1');
  assert.equal(growthReviews(b, node.id).length, 1);
});
