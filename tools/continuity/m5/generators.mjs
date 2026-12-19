/**
 * M5 synthetic workload planner and deterministic trace generator.
 * Pure data only: no filesystem, network, profile, database, or process access.
 * A recipe is NOT a measured fixture or an acceptance claim. A harness adapter
 * must materialize it through the real product APIs after M3/M4 interfaces settle.
 */
export const M5_GENERATOR_VERSION = 1;
export const M5_SEED = 0x9e3779b9;
export const SCALES = Object.freeze([1, 10, 100]);
export const FIXED_M1_BASE = Object.freeze({ versions: 3176, currentNodes: 3171, edges: 9578, experiences: 466, skills: 32, pages: 2480 });

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const assertScale = (scale) => { if (!SCALES.includes(scale)) throw new TypeError('scale must be one of 1, 10, 100'); };
const assertPositiveInt = (value, name) => { if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(name + ' must be a positive safe integer'); };

/** Proposed M5 recipe: exactly x1/x10/x100 on each dimension, with distribution weights kept constant. */
export function buildWorkloadRecipe({ scale = 1, seed = M5_SEED } = {}) {
  assertScale(scale); if (!Number.isSafeInteger(seed) || seed < 0) throw new TypeError('seed must be a non-negative safe integer');
  const s = scale;
  const count = (base) => base * s;
  return Object.freeze({
    generatorVersion: M5_GENERATOR_VERSION, seed, scale, status: 'proposed-test-input-only',
    note: 'Synthetic isolated corpus design; not a product data migration and not an M1/M2/M3/M4 acceptance result.',
    m1: Object.freeze({ ...FIXED_M1_BASE, versions: FIXED_M1_BASE.versions * s, currentNodes: FIXED_M1_BASE.currentNodes * s, edges: FIXED_M1_BASE.edges * s, experiences: FIXED_M1_BASE.experiences * s, skills: FIXED_M1_BASE.skills * s, pages: FIXED_M1_BASE.pages * s, reuseTool: 'tools/continuity/storage/m1-benchmark.mjs (regression only; existing M1 evidence cannot be relabeled M5)' }),
    m2: Object.freeze({ threads: count(120), eventsPerThread: 30, revisionsPerThread: 6, evidencePerThread: 4, deliveriesPerThread: 12, bindingsPerThread: 2, workspaces: 8, revisionHistoryRetention: true }),
    m3: Object.freeze({ memoryItems: count(480), versionsPerItemAvg: 1.5, linksPerItem: 3, deliverables: count(120), reports: count(96), decisions: count(72), commits: count(48), embeddingsPerItem: 1, scopeCount: 24, exactVectorBaseline: true }),
    m4: Object.freeze({ memories: count(240), versionsPerMemoryAvg: 1.25, ruleCandidates: count(64), ruleReviews: count(80), pinnedFacts: count(40), alwaysRules: 6, pinnedHotSetBounded: true, temperatureMix: Object.freeze({ hot: 0.12, warm: 0.23, cold: 0.65 }) }),
    longSession: Object.freeze({ sessions: count(16), turnsPerSession: 120, compactionsPerSession: 8, coldMigrationsPerSession: 6, restartsPerSession: 4, revisionsPerTurnApprox: 1 }),
    hotReadTargets: Object.freeze({ pointLookups: 16, adjacency: 8, listQueries: 8, retrievalQueries: 8, lineageQueries: 4 }),
    writeBatch: Object.freeze({ sequentialRounds: 100, burstSize: 80, queueLimit: 256, readerFraction: 0.25 })
  });
}

/** Deterministic M2 work-view trace. Every committed revision changes exactly one semantic slot and increments revision_no. */
export function generateLongSessionTrace({ rounds = 24, seed = M5_SEED, threadId = 'm5-synth-thread-0001' } = {}) {
  assertPositiveInt(rounds, 'rounds'); if (!Number.isSafeInteger(seed) || seed < 0) throw new TypeError('seed must be a non-negative safe integer');
  if (typeof threadId !== 'string' || !/^[a-z0-9][a-z0-9_-]{2,63}$/i.test(threadId)) throw new TypeError('threadId must be a short synthetic identifier');
  const rng = mulberry32(seed >>> 0); const trace = [];
  const tags = ['plan', 'evidence', 'delivery', 'clarification', 'regression'];
  for (let turn = 0; turn < rounds; turn++) {
    let operation = 'ack'; let changedSlot = null;
    if (turn === 0) { operation = 'start'; changedSlot = 'goal'; }
    else if (turn % 11 === 10) { operation = 'goal_change'; changedSlot = 'goal'; }
    else if (turn % 7 === 6) { operation = 'complete_step'; changedSlot = 'done'; }
    else if (turn % 5 === 4) { operation = 'compaction'; changedSlot = 'plan'; }
    else if (turn % 4 === 3) { operation = 'new_decision'; changedSlot = 'decisions'; }
    else if (turn % 3 === 2) { operation = 'evidence_update'; changedSlot = 'evidence'; }
    else if (turn % 6 === 1) { operation = 'ack'; changedSlot = null; }
    else { operation = 'progress'; changedSlot = 'plan'; }
    const syntheticText = 'SYNTHETIC_M5_' + (operation === 'ack' ? '嗯' : operation) + '_' + String(turn).padStart(4, '0') + '_' + Math.floor(rng() * 1e9).toString(36);
    trace.push(Object.freeze({ turn, operation, changedSlot, userText: syntheticText, threadId, mustNotCarryToolOutputAsUser: true, expected: Object.freeze({ revisionIncrement: !['ack'].includes(operation) ? 1 : 0, preservesGoalExceptGoalChange: operation !== 'goal_change', preservesAllDoneExceptCompletion: true, noDuplicateDone: true, mustNotUseBareContinueAsMemoryQuery: operation === 'ack' }) }));
  }
  return trace;
}

export function summarizeTrace(trace) {
  if (!Array.isArray(trace)) throw new TypeError('trace must be an array');
  const byOperation = {}; const changed = {};
  for (const e of trace) { byOperation[e.operation] = (byOperation[e.operation] || 0) + 1; if (e.changedSlot) changed[e.changedSlot] = (changed[e.changedSlot] || 0) + 1; }
  return { generatorVersion: M5_GENERATOR_VERSION, rounds: trace.length, byOperation, changed, deterministic: true };
}
