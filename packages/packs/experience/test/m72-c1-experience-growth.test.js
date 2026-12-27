// M7.2c1 pure experience growth decision and pack auto-promotion tests.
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
import {
  experiencePackPlugin, EXPERIENCE_PACK_SERVICE, experienceGrowthDecision, experienceGrowthReviewId,
  EXPERIENCE_GROWTH_POLICY_VERSION, EXPERIENCE_GROWTH_ACTOR,
} from '../src/index.js';

function lesson(state = 'candidate', revision = 1, id = 'exp-1') { return { id, state, revision }; }
function supports(...keys) { return keys.map((independenceKey, index) => ({ id: 'ev-' + index, stance: 'supports', independenceKey })); }
function feedback(...outcomes) { return outcomes.map((outcome, index) => ({ id: 'fb-' + index, outcome })); }

test('two independent supports plus one real outcome and no contradiction auto-verifies a candidate', () => {
  const decision = experienceGrowthDecision({ lesson: lesson('candidate'), evidence: supports('src-a', 'src-b'), feedback: feedback('helped'), contradictions: [] });
  assert.equal(decision.decision, 'verify');
  assert.equal(decision.action, 'verify-then-activate');
  assert.equal(decision.independentSupports, 2);
  assert.equal(decision.realOutcomes, 1);
  assert.equal(decision.unresolvedContradictions, 0);
  assert.equal(decision.policyVersion, EXPERIENCE_GROWTH_POLICY_VERSION);
  assert.equal(decision.actor, EXPERIENCE_GROWTH_ACTOR);
  assert.ok(Object.isFrozen(decision));
});

test('repeated restatements with the same independenceKey count as a single independent support', () => {
  const decision = experienceGrowthDecision({ lesson: lesson('candidate'), evidence: supports('same', 'same', 'same'), feedback: feedback('helped') });
  assert.equal(decision.independentSupports, 1);
  assert.equal(decision.decision, 'hold');
  assert.ok(decision.reasons.includes('insufficient-independent-supports'));
});

test('missing any one of supports, real outcome or contradiction-free keeps the lesson candidate', () => {
  const noSupports = experienceGrowthDecision({ lesson: lesson(), evidence: supports('only-one'), feedback: feedback('helped') });
  assert.equal(noSupports.decision, 'hold');
  const allSupports = experienceGrowthDecision({ lesson: lesson(), evidence: supports('a', 'b'), feedback: [], contradictions: [] });
  assert.equal(allSupports.decision, 'hold'); assert.ok(allSupports.reasons.includes('insufficient-real-outcomes'));
  const contradictory = experienceGrowthDecision({ lesson: lesson(), evidence: [...supports('a', 'b'), { id: 'c1', stance: 'contradicts', independenceKey: 'c' }], feedback: feedback('helped') });
  assert.equal(contradictory.decision, 'hold'); assert.equal(contradictory.unresolvedContradictions, 1); assert.ok(contradictory.reasons.includes('unresolved-contradictions'));
});

test('neutral and unknown feedback never count as outcome or negative', () => {
  const decision = experienceGrowthDecision({ lesson: lesson(), evidence: supports('a', 'b'), feedback: feedback('neutral', 'unknown'), contradictions: [] });
  assert.equal(decision.realOutcomes, 0);
  assert.equal(decision.helped, 0);
  assert.equal(decision.hurt, 0);
  assert.equal(decision.decision, 'hold');
  const unknown = experienceGrowthDecision({ lesson: lesson('active'), evidence: supports('a', 'b'), feedback: feedback('unknown'), contradictions: [] });
  assert.equal(unknown.decision, 'hold');
  assert.equal(unknown.hurt, 0);
});

test('a verified lesson with the exact threshold decision activates', () => {
  const decision = experienceGrowthDecision({ lesson: lesson('verified', 2), evidence: supports('a', 'b'), feedback: feedback('helped'), contradictions: [] });
  assert.equal(decision.decision, 'activate');
  assert.equal(decision.action, 'activate');
  assert.deepEqual(decision.reasons, ['independent-supports', 'real-outcome', 'no-unresolved-contradiction']);
});

test('an active lesson with a real hurt outcome is decided as weakened', () => {
  const decision = experienceGrowthDecision({ lesson: lesson('active', 3), evidence: supports('a', 'b'), feedback: feedback('hurt'), contradictions: [] });
  assert.equal(decision.decision, 'weaken');
  assert.equal(decision.hurt, 1);
  assert.equal(decision.decision === 'hold', false);
});

test('resolved contradictions do not block growth while unresolved ones do', () => {
  const resolved = experienceGrowthDecision({ lesson: lesson(), evidence: supports('a', 'b'), feedback: feedback('helped'), contradictions: [{ id: 'c1', stance: 'contradicts', resolved: true }] });
  assert.equal(resolved.unresolvedContradictions, 0);
  assert.equal(resolved.decision, 'verify');
  const unresolved = experienceGrowthDecision({ lesson: lesson(), evidence: supports('a', 'b'), feedback: feedback('helped'), contradictions: [{ id: 'c1', stance: 'contradicts' }] });
  assert.equal(unresolved.decision, 'hold');
});

test('growth review id is deterministic per node, revision, evidence digest and policy version', () => {
  const input = { lesson: lesson('candidate', 4, 'exp-r'), evidence: supports('a', 'b'), feedback: feedback('helped'), contradictions: [] };
  const first = experienceGrowthDecision(input);
  const second = experienceGrowthDecision({ ...input });
  assert.equal(first.evidenceDigest, second.evidenceDigest);
  assert.equal(first.reviewId, second.reviewId);
  assert.equal(first.reviewId, experienceGrowthReviewId({ nodeId: 'exp-r', revision: 4, evidenceDigest: first.evidenceDigest }));
  assert.ok(first.reviewId.startsWith('experience-growth:exp-r:4:'));
  assert.ok(first.reviewId.endsWith(':' + EXPERIENCE_GROWTH_POLICY_VERSION));
  const changed = experienceGrowthDecision({ ...input, feedback: feedback('hurt') });
  assert.notEqual(changed.evidenceDigest, first.evidenceDigest);
  assert.notEqual(changed.reviewId, first.reviewId);
});

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c1-growth-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  return { pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE), governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches') };
}
const BASE = { text: 'Always close temp handles before removing files.', title: 'Temp handles', theme: 'testing', scope: 'tests' };

test('evidence and outcome writes recompute growth once and activate with an idempotent machine review', async (t) => {
  const { pack, governance, switches } = await boot(t);
 switches.setEnabled('experience.telemetry', true);
  switches.setEnabled('experience.growth', true);
  const node = pack.capture(BASE);
  const s1 = governance.addSource({ kind: 'conversation', uri: 'growth://a' });
  const s2 = governance.addSource({ kind: 'conversation', uri: 'growth://b' });
  pack.attachEvidence({ nodeId: node.id, sourceId: s1.id, independenceKey: 'a' });
  pack.attachEvidence({ nodeId: node.id, sourceId: s2.id, independenceKey: 'b' });
  assert.equal(pack.get(node.id).state, 'candidate', 'supports alone do not activate');
  pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  assert.equal(pack.get(node.id).state, 'active', 'write triggers verify then activate');
  const reviews = governance.listReviews({ nodeId: node.id });
  assert.equal(reviews.length, 1);
  const review = reviews[0];
  assert.equal(review.decision, 'approve');
  assert.equal(review.reviewer, EXPERIENCE_GROWTH_ACTOR);
  assert.ok(review.id.startsWith('experience-growth:' + node.id + ':'));
  const active = pack.get(node.id);
  const rerun = pack.applyGrowth({ nodeId: node.id });
  assert.equal(rerun.decision, 'hold');
  assert.equal(pack.get(node.id).revision, active.revision, 'recompute never revises twice');
  assert.equal(governance.listReviews({ nodeId: node.id }).length, 1, 'review id is idempotent');
});

test('a real hurt outcome on an active grown lesson transitions to weakened and stays there', async (t) => {
  const { pack, governance, switches } = await boot(t);
 switches.setEnabled('experience.telemetry', true);
  switches.setEnabled('experience.growth', true);
  const node = pack.capture(BASE);
  const s1 = governance.addSource({ kind: 'conversation', uri: 'growth://c' });
  const s2 = governance.addSource({ kind: 'conversation', uri: 'growth://d' });
  pack.attachEvidence({ nodeId: node.id, sourceId: s1.id, independenceKey: 'c' });
  pack.attachEvidence({ nodeId: node.id, sourceId: s2.id, independenceKey: 'd' });
  pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  assert.equal(pack.get(node.id).state, 'active');
  const hurt = pack.recordOutcome({ nodeId: node.id, outcome: 'hurt' });
  assert.equal(hurt.node.state, 'weakened');
  assert.equal(pack.get(node.id).state, 'weakened');
  const recomputed = pack.applyGrowth({ nodeId: node.id });
  assert.equal(recomputed.decision, 'hold');
  assert.equal(pack.get(node.id).state, 'weakened');
});
