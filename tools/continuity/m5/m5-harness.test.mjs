/** Own M5 pre-work tests: pure generator invariants + one isolated real-SQLite M1/M2 interface smoke. */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { buildWorkloadRecipe, generateLongSessionTrace, summarizeTrace, M5_SEED, SCALES, FIXED_M1_BASE } from './generators.mjs';
import { runSelfCheck } from './harness.mjs';

test('workload recipe scales every M1..M4 test dimension exactly and is deterministic', () => {
  const a = buildWorkloadRecipe({ scale: 1, seed: M5_SEED });
  const b = buildWorkloadRecipe({ scale: 1, seed: M5_SEED });
  assert.deepEqual(a, b); assert.deepEqual(a.m1, { ...FIXED_M1_BASE, reuseTool: a.m1.reuseTool });
  for (const scale of SCALES) {
    const r = buildWorkloadRecipe({ scale, seed: 7 });
    assert.equal(r.scale, scale); assert.equal(r.status, 'proposed-test-input-only');
    assert.equal(r.m1.currentNodes, FIXED_M1_BASE.currentNodes * scale);
    assert.equal(r.m1.experiences, FIXED_M1_BASE.experiences * scale);
    assert.equal(r.m2.threads, 120 * scale);
    assert.equal(r.m3.memoryItems, 480 * scale);
    assert.equal(r.m4.memories, 240 * scale);
    assert.equal(r.m4.alwaysRules, 6, 'bounded always-on rules do not scale with corpus');
    assert.equal(r.writeBatch.queueLimit, 256);
    assert.equal(r.longSession.compactionsPerSession, 8);
  }
  assert.throws(() => buildWorkloadRecipe({ scale: 2 }), /scale/);
  assert.throws(() => buildWorkloadRecipe({ scale: 1, seed: -1 }), /seed/);
});

test('long-session trace is reproducible synthetic data with explicit turn operations', () => {
  const t1 = generateLongSessionTrace({ rounds: 120, seed: 17, threadId: 'm5-test-thread' });
  const t2 = generateLongSessionTrace({ rounds: 120, seed: 17, threadId: 'm5-test-thread' });
  assert.deepEqual(t1, t2); assert.equal(t1.length, 120);
  assert.equal(t1[0].operation, 'start'); assert.equal(t1[0].changedSlot, 'goal');
  assert.equal(new Set(t1.map((e) => e.userText)).size, t1.length);
  assert.ok(t1.every((e) => e.userText.startsWith('SYNTHETIC_M5_') && e.mustNotCarryToolOutputAsUser === true));
  const s = summarizeTrace(t1); assert.equal(s.rounds, 120); assert.equal(s.byOperation.start, 1); assert.ok(s.byOperation.goal_change >= 10); assert.ok(s.byOperation.compaction >= 16); assert.equal(s.byOperation.ack, 6, 'bare acknowledgements are part of the long-session trace'); assert.equal(t1.find((e) => e.operation === 'ack').changedSlot, null);
  assert.throws(() => generateLongSessionTrace({ rounds: 0 }), /rounds/);
  assert.throws(() => generateLongSessionTrace({ rounds: 2, threadId: '../real' }), /threadId/);
});

test('M1/M2 isolated real-SQLite self-check: write, hash readback, restart, cleanup', { timeout: 60000 }, async () => {
  const ev = await runSelfCheck();
  assert.equal(ev.error, undefined, ev.error);
  assert.equal(ev.valid, true); assert.equal(ev.notGate, true); assert.equal(ev.synthetic, true); assert.equal(ev.m5Accepted, false);
  assert.equal(ev.m1.valid, true); assert.equal(ev.m1.nodes.length, 3); assert.equal(ev.m1.edges.length, 2); assert.equal(ev.m1.restartCheckedNodes, 3); assert.equal(ev.m1.restartCheckedEdges, 2);
  assert.equal(ev.m2.valid, true); assert.equal(ev.m2.restart.viewHashMatches, true); assert.equal(ev.m2.restart.revisionNo, 2); assert.equal(ev.m2.threadsListed, 1);
  assert.ok(path.resolve(ev.tempRoot).startsWith(path.resolve(os.tmpdir()) + path.sep)); assert.equal(ev.cleanup.removed, true);
});
