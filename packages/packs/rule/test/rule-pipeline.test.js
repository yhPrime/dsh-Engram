// Real-kernel integration through auto-production → graph-organize → write-gate:
// generic prefix type resolution, rule-gate-v1 decisions, supersede/correct, forget and claim idempotence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RULE_TYPE_ID, RULE_SCHEMA_VERSION, RULE_CLAIM_EVIDENCE, RULE_CLAIM_EXTRACTOR_ID, claimRuleCandidates } from '../src/index.js';
import { bootRule } from './helpers.js';
import { S1_REVIEW_ORACLE_FIXTURES } from './s1-review-oracle-fixtures.js';
import { S1_REVIEW_FIX3_FIXTURES } from './s1-review-fix3-fixtures.js';

const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const nodeIdOf = (candidateId) => 'auto:' + candidateId;

function seedCandidate(store, seqState, overrides = {}) {
  const seq = overrides.seq ?? (seqState.value += 1);
  const sessionId = overrides.sessionId ?? 'rules-session';
  const eventId = `${sessionId}:${seq}`;
  const timestamp = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, timestamp, 'user.message', 'user', `raw/events/rule/${sessionId}/${seq}.jsonl`,
    null, null, `turn-${seq}`, 'conversation', 'a'.repeat(64), timestamp,
  );
  const candidateId = overrides.candidateId ?? `rule-test-candidate-${seq}`;
  const operation = overrides.operation ?? 'remember';
  const data = overrides.data ?? { title: '回答格式', text: '用户明确要求：所有回答先给结论。' };
  const canonicalKey = overrides.canonicalKey ?? `rule:test:${seq}`;
  const extractor = overrides.extractor ?? 'rule-test-extractor';
  const policyVersion = overrides.policyVersion ?? 'rule-test-policy-v1';
  const independenceKey = overrides.independenceKey ?? `user:rule-test:${seq}`;
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, 'rule', JSON.stringify(data), operation, canonicalKey,
    JSON.stringify([eventId]), independenceKey, null, extractor, policyVersion, timestamp,
  );
  return { candidateId, eventId, seq, operation, data, canonicalKey };
}

test('real pipeline resolves kind=rule to rule.directive and rule-gate-v1 activates explicit claims while weak or invalid claims fail closed', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  const strong = seedCandidate(b.store, seq, {
    candidateId: 'rules-explicit', canonicalKey: 'rule:answer-format', independenceKey: 'user:rule-format',
    data: { title: '回答格式', text: '用户明确要求：所有回答先给结论。', scope: 'project', environment: 'production' },
  });
  const weak = seedCandidate(b.store, seq, {
    candidateId: 'rules-weak', canonicalKey: 'rule:answer-guess', independenceKey: 'user:rule-guess',
    data: { title: '猜测', text: '所有回答先给结论。', scope: 'project', environment: 'production' },
  });
  // M7 S1 review P1-2 reproductions through the real organize gate: all must stay dormant.
  const weakExtras = [
    ['rules-weak-hedged', 'rule:weak-hedged', '弱化', '用户不太要求每次先给结论。'],
    ['rules-weak-asked', 'rule:weak-asked', 'Question', 'The user asked if the weather was nice.'],
    ['rules-weak-stated', 'rule:weak-stated', 'Fact', 'The user stated that the sky is blue.'],
    ['rules-weak-stated-modal', 'rule:weak-stated-modal', 'Fact', 'The user stated that every answer must be blue.'],
  ].map(([candidateId, canonicalKey, title, text]) => seedCandidate(b.store, seq, {
    candidateId, canonicalKey, independenceKey: 'user:' + candidateId,
    data: { title, text, scope: 'project', environment: 'production' },
  }));
  const weakOnes = [weak, ...weakExtras];
  const invalid = seedCandidate(b.store, seq, {
    candidateId: 'rules-missing-title', canonicalKey: 'rule:invalid-data', independenceKey: 'user:rule-invalid',
    data: { text: '用户明确要求：所有回答先给引用。' },
  });
  const report = b.organizer.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 7);
  assert.equal(report.active, 1);
  assert.equal(report.dormant, 5);
  assert.equal(report.rejected, 1);
  assert.equal(report.failed, 0);
  assert.equal(report.pending, 0);
  assert.equal(report.results.find((r) => r.candidateId === strong.candidateId).status, 'active');
  for (const weakCase of weakOnes) {
    assert.equal(report.results.find((r) => r.candidateId === weakCase.candidateId).status, 'dormant', weakCase.candidateId);
  }
  const invalidResult = report.results.find((r) => r.candidateId === invalid.candidateId);
  assert.equal(invalidResult.status, 'rejected');
  assert.equal(invalidResult.threshold, null, 'schema-invalid data never reaches the gate');

  const strongNode = b.graph.getNode(nodeIdOf(strong.candidateId));
  const weakNode = b.graph.getNode(nodeIdOf(weak.candidateId));
  assert.equal(b.graph.getNode(nodeIdOf(invalid.candidateId)), undefined);
  assert.equal(strongNode.typeId, RULE_TYPE_ID);
  assert.equal(weakNode.typeId, RULE_TYPE_ID);
  assert.equal(strongNode.schemaVersion, RULE_SCHEMA_VERSION);
  assert.equal(strongNode.state, 'active');
  assert.equal(weakNode.state, 'draft', 'a dormant rule is a non-recallable draft because rule.directive has no dormant state');
  for (const weakCase of weakExtras) {
    const extraNode = b.graph.getNode(nodeIdOf(weakCase.candidateId));
    assert.equal(extraNode.typeId, RULE_TYPE_ID, weakCase.candidateId);
    assert.equal(extraNode.state, 'draft', weakCase.candidateId);
    assert.equal(b.pack.get(extraNode.id).state, 'draft', weakCase.candidateId);
  }
  assert.equal(b.pack.get(strongNode.id).state, 'active');
  assert.equal(b.pack.get(weakNode.id).state, 'draft');
  assert.deepEqual(b.pack.list({ state: 'active' }).map((n) => n.id), [strongNode.id]);
  assert.deepEqual(b.pack.list({ state: 'draft' }).map((n) => n.id).sort(), weakOnes.map((r) => nodeIdOf(r.candidateId)).sort());
  assert.equal(b.graph.listNodes({ typeId: 'memory.fact' }).length, 0);

  const strongReview = b.governance.listReviews({ nodeId: strongNode.id });
  const weakReview = b.governance.listReviews({ nodeId: weakNode.id });
  assert.equal(strongReview[0].decision, 'approve');
  assert.equal(weakReview[0].decision, 'defer');
  assert.match(strongReview[0].reviewer, /^auto-governor:/u);
  assert.deepEqual(strongNode.data, strong.data);
  const strongLedger = b.store.get('SELECT status, decision, is_fact FROM engram_graph_organize_items WHERE candidate_id = ?', strong.candidateId);
  const weakLedger = b.store.get('SELECT status, decision, is_fact FROM engram_graph_organize_items WHERE candidate_id = ?', weak.candidateId);
  assert.deepEqual({ ...strongLedger }, { status: 'active', decision: 'active', is_fact: 1 });
  assert.deepEqual({ ...weakLedger }, { status: 'dormant', decision: 'dormant', is_fact: 1 });
  assert.equal(b.organizer.status().pending, 0);
});

test('real pipeline correct supersedes the old active rule via four-state transition and forget retires only the live replacement', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  const canonicalKey = 'rule:format:verbosity';
  const original = seedCandidate(b.store, seq, {
    candidateId: 'rules-original', canonicalKey, independenceKey: 'user:rule-original',
    data: { title: '回答详细度', text: '用户明确要求：所有回答先给详细推理。', scope: 'project', environment: 'production' },
  });
  const first = b.organizer.organizeCandidate(original.candidateId);
  assert.equal(first.status, 'active');
  const oldId = nodeIdOf(original.candidateId);
  const oldActive = b.pack.get(oldId);
  assert.equal(oldActive.state, 'active');

  const correction = seedCandidate(b.store, seq, {
    candidateId: 'rules-corrected', canonicalKey, operation: 'correct', independenceKey: 'user:rule-corrected',
    data: { title: '回答详细度', text: '用户明确要求：所有回答先给结论。', scope: 'project', environment: 'production' },
  });
  const corrected = b.organizer.organizeCandidate(correction.candidateId);
  assert.equal(corrected.status, 'active');
  const newId = nodeIdOf(correction.candidateId);
  assert.deepEqual(corrected.supersedes, [oldId]);
  assert.equal(corrected.nodeId, newId);
  const oldNode = b.graph.getNode(oldId);
  const replacement = b.graph.getNode(newId);
  assert.equal(oldNode.state, 'superseded', 'active→superseded must be reachable or graph-organize correct fails');
  assert.equal(replacement.state, 'active');
  assert.equal(replacement.typeId, RULE_TYPE_ID);
  assert.equal(replacement.data.text, correction.data.text);
  assert.deepEqual(b.graph.listEdges({ fromId: oldId, relation: 'superseded-by' }).map((edge) => edge.toId), [newId]);
  assert.deepEqual(b.pack.list({ state: 'active' }).map((n) => n.id), [newId]);
  assert.deepEqual(b.pack.list({ state: 'superseded' }).map((n) => n.id), [oldId]);
  assert.throws(() => b.pack.retire({ nodeId: oldId, expectedRevision: oldNode.revision }), (error) => error.code === 'RULE_STATE_INVALID');

  const forget = seedCandidate(b.store, seq, {
    candidateId: 'rules-forget', canonicalKey, operation: 'forget', independenceKey: 'user:rule-forget',
    data: { title: '回答详细度', text: '不再生效', scope: 'project', environment: 'production' },
  });
  const forgotten = b.organizer.organizeCandidate(forget.candidateId);
  assert.equal(forgotten.status, 'retired');
  assert.deepEqual(forgotten.retiredNodeIds, [newId], 'terminal superseded node is not a forget target');
  assert.equal(b.graph.getNode(newId).state, 'retired');
  assert.equal(b.graph.getNode(oldId).state, 'superseded', 'the historical superseded revision is never re-typed or resurrected');
  assert.equal(b.pack.list({ state: 'active' }).length, 0);
  assert.deepEqual(b.pack.list().map((n) => n.id).sort(), [oldId, newId].sort());
  assert.equal(b.graph.listEdges({ fromId: oldId, relation: 'superseded-by' }).length, 1, 'supersede evidence remains on the retired household');
  const noop = seedCandidate(b.store, seq, {
    candidateId: 'rules-forget-again', canonicalKey, operation: 'forget', independenceKey: 'user:rule-forget-again',
    data: { title: '回答详细度', text: '不再生效', scope: 'project', environment: 'production' },
  });
  assert.equal(b.organizer.organizeCandidate(noop.candidateId).status, 'noop', 'retired rules are no longer live targets');
});

test('claimed committed fact candidates dedupe by canonicalKey on the real pipeline; same-source replay is a ledger idempotent return', async (t) => {
  const b = await bootRule(t, { pipeline: true, memory: true });
  const factA = b.memory.capture({ title: '回答格式', text: '用户明确要求：所有回答先给结论。', kind: 'fact', theme: 'format' });
  const activeFact = b.memory.promote({ nodeId: factA.id, expectedRevision: 1, reviewer: 'memory-reviewer' });
  assert.equal(activeFact.state, 'active');
  const factB = b.memory.capture({ title: '回答格式', text: '用户明确要求：所有回答先给结论。', kind: 'fact', theme: 'format' });
  assert.equal(factB.id === factA.id, false);
  const claimA = b.pack.claim(b.memory.get(factA.id));
  const claimB = b.pack.claim(b.memory.get(factB.id));
  assert.equal(claimA.length, 1);
  assert.equal(claimB.length, 1);
  assert.equal(claimA[0].evidence, RULE_CLAIM_EVIDENCE);
  assert.equal(claimA[0].extractor, RULE_CLAIM_EXTRACTOR_ID);
  assert.deepEqual(claimA[0].sourceNodeIds, [factA.id]);
  assert.deepEqual(claimB[0].sourceNodeIds, [factB.id]);
  assert.equal(claimA[0].canonicalKey, claimB[0].canonicalKey);
  assert.notEqual(claimA[0].candidateId, claimB[0].candidateId);
  assert.equal(b.pack.list().length, 0, 'claim extraction is pure and writes no rule node');
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 0);

  const seq = { value: 0 };
  // auto-production stamps the observed event refs when it enqueues an extractor result;
  // pure claim extraction from a committed node intentionally carries no event refs.
  const first = seedCandidate(b.store, seq, {
    candidateId: claimA[0].candidateId, canonicalKey: claimA[0].canonicalKey, data: claimA[0].data,
    independenceKey: claimA[0].independenceKey, extractor: claimA[0].extractor, policyVersion: claimA[0].policyVersion,
  });
  const second = seedCandidate(b.store, seq, {
    candidateId: claimB[0].candidateId, canonicalKey: claimB[0].canonicalKey, data: claimB[0].data,
    independenceKey: claimB[0].independenceKey, extractor: claimB[0].extractor, policyVersion: claimB[0].policyVersion,
  });
  const admitted = b.organizer.organizeCandidate(first.candidateId);
  assert.equal(admitted.status, 'active');
  const ruleId = nodeIdOf(first.candidateId);
  assert.equal(b.pack.get(ruleId).state, 'active');
  assert.deepEqual(b.pack.get(ruleId).data, { text: claimA[0].data.text, title: claimA[0].data.title });
  const replay = b.organizer.organizeCandidate(first.candidateId);
  assert.equal(replay.alreadyOrganized, true);
  assert.equal(replay.status, 'active');
  assert.equal(replay.nodeId, ruleId);
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 1, 'repeating the same claim never creates a second rule household');

  const duplicate = b.organizer.organizeCandidate(second.candidateId);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.duplicateOf, ruleId);
  assert.equal(duplicate.nodeId, ruleId);
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 1, 'same canonicalKey from another committed source resolves to the same rule');
  assert.equal(b.memory.get(factA.id).state, 'active', 'source memory material remains stored and untouched by claim/dedupe');
  assert.equal(b.memory.get(factB.id).state, 'candidate');
  assert.equal(b.organizer.status().pending, 0);
});

// M7 S1 review fix-2: the reviewer previously observed 14 extended variants leaking through
// auto-production → graph-organize → rule-gate → GAM. This pins all 43 persisted texts at
// that real layer: 14 active nodes and 29 dormant candidates whose draft nodes never activate.
test('S1 reviewer oracle fix-2: real organize pipeline activates exactly the 14 positives and keeps all 29 negatives dormant as draft nodes', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  const seeded = new Map();
  for (const fixture of S1_REVIEW_ORACLE_FIXTURES) {
    const candidateId = 's1-oracle-' + fixture.id;
    seedCandidate(b.store, seq, {
      candidateId,
      canonicalKey: 'rule:s1oracle:' + fixture.id,
      independenceKey: 'user:s1oracle:' + fixture.id,
      data: { title: 'S1 oracle ' + fixture.id, text: fixture.text },
    });
    seeded.set(candidateId, fixture);
  }
  assert.equal(seeded.size, 43);
  const report = b.organizer.organize({ limit: 100 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 43);
  assert.equal(report.failed, 0);
  assert.equal(report.pending, 0);
  assert.equal(report.rejected, 0);
  assert.equal(report.active, 14);
  assert.equal(report.dormant, 29);
  assert.equal(report.results.length, 43);
  const activeIds = [];
  for (const [candidateId, fixture] of seeded) {
    const result = report.results.find((entry) => entry.candidateId === candidateId);
    assert.ok(result, fixture.id + ' must be processed');
    assert.equal(result.status, fixture.expected === 'active' ? 'active' : 'dormant', fixture.id + ' organize status');
    const node = b.graph.getNode(nodeIdOf(candidateId));
    assert.ok(node, fixture.id + ' must have a persisted rule node');
    assert.equal(node.typeId, RULE_TYPE_ID, fixture.id);
    assert.equal(node.schemaVersion, RULE_SCHEMA_VERSION, fixture.id);
    assert.equal(node.state, fixture.expected === 'active' ? 'active' : 'draft', fixture.id + ' GAM state');
    assert.equal(b.pack.get(node.id).state, fixture.expected === 'active' ? 'active' : 'draft', fixture.id + ' RulePack state');
    assert.deepEqual(node.data, { title: 'S1 oracle ' + fixture.id, text: fixture.text }, fixture.id + ' data');
    if (fixture.expected === 'active') activeIds.push(node.id);
  }
  assert.equal(activeIds.length, 14);
  assert.deepEqual([...b.pack.list({ state: 'active' }).map((node) => node.id)].sort(), activeIds.sort());
  assert.equal(b.pack.list({ state: 'draft' }).length, 29);
  assert.equal(b.pack.list({ state: 'superseded' }).length, 0);
  assert.equal(b.pack.list({ state: 'retired' }).length, 0);
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 43);
  assert.equal(b.graph.listNodes({ typeId: 'memory.fact' }).length, 0);
  assert.equal(b.organizer.status().pending, 0);
});

// M7 S1 fix-3 four-layer evidence for the 49-row matrix. Pure classifier/candidates are
// asserted in claim-extractor.test.js and direct gate in rule-gate.test.js; this test seeds
// the real organizer with the extractor's data (including data.conditional=true for L2) and
// also with raw residual negatives, then verifies only the 9 L1 positives become active.
test('S1 reviewer fix-3: real organize persists exactly 9 active rules; 11 conditional candidates and 29 weak candidates remain non-active drafts', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  const seeded = new Map();
  for (const fixture of S1_REVIEW_FIX3_FIXTURES) {
    const base = { title: 'S1 fix3 ' + fixture.id, text: fixture.text };
    const source = {
      id: 's1-fix3-source/' + fixture.id, typeId: 'memory.fact', schemaVersion: 1,
      data: { ...base, kind: 'fact', theme: 'review' },
    };
    const claimed = claimRuleCandidates(source);
    let data;
    if (fixture.expected === 'dormant') {
      assert.deepEqual(claimed, [], fixture.id + ' residual negative has no extracted candidate');
      // Defence in depth: seed the raw memory-shaped candidate directly, as if an upstream
      // extractor proposed it. The organizer's gate must still leave it dormant/draft.
      data = base;
    } else {
      assert.equal(claimed.length, 1, fixture.id + ' claims exactly one candidate');
      data = claimed[0].data;
      if (fixture.expected === 'conditional-dormant') {
        assert.equal(data.conditional, true, fixture.id + ' extractor sets data.conditional=true');
      } else {
        assert.equal(Object.hasOwn(data, 'conditional'), false, fixture.id + ' L1 candidate is unconditional');
      }
    }
    const candidateId = 's1-fix3-' + fixture.id;
    seedCandidate(b.store, seq, {
      candidateId,
      canonicalKey: 'rule:s1fix3:' + fixture.id,
      independenceKey: 'user:s1fix3:' + fixture.id,
      data,
      extractor: claimed[0]?.extractor ?? 's1-fix3-raw-negative-seed',
      policyVersion: claimed[0]?.policyVersion ?? 's1-fix3-raw-negative-seed-v1',
    });
    seeded.set(candidateId, { fixture, data });
  }
  assert.equal(seeded.size, 49);
  const report = b.organizer.organize({ limit: 100 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 49);
  assert.equal(report.failed, 0);
  assert.equal(report.pending, 0);
  assert.equal(report.rejected, 0);
  assert.equal(report.active, 9);
  assert.equal(report.dormant, 40);
  assert.equal(report.results.length, 49);
  const activeIds = [];
  const conditionalDraftIds = [];
  const weakDraftIds = [];
  for (const [candidateId, { fixture, data }] of seeded) {
    const result = report.results.find((entry) => entry.candidateId === candidateId);
    assert.ok(result, fixture.id + ' must be processed');
    const shouldBeActive = fixture.expected === 'active';
    assert.equal(result.status, shouldBeActive ? 'active' : 'dormant', fixture.id + ' organize status');
    assert.equal(result.decision, shouldBeActive ? 'active' : 'dormant', fixture.id + ' gate decision');
    const node = b.graph.getNode(nodeIdOf(candidateId));
    assert.ok(node, fixture.id + ' must have a persisted rule node');
    assert.equal(node.typeId, RULE_TYPE_ID, fixture.id);
    assert.equal(node.schemaVersion, RULE_SCHEMA_VERSION, fixture.id);
    assert.equal(node.state, shouldBeActive ? 'active' : 'draft', fixture.id + ' GAM state');
    assert.equal(b.pack.get(node.id).state, shouldBeActive ? 'active' : 'draft', fixture.id + ' RulePack state');
    assert.deepEqual(node.data, data, fixture.id + ' persisted data equals extractor output');
    if (fixture.expected === 'conditional-dormant') {
      assert.equal(result.threshold.reason, 'conditional-review', fixture.id + ' organizer records the conditional review reason');
      assert.equal(node.data.conditional, true, fixture.id + ' conditional marker is durable');
      assert.equal(node.state, 'draft', fixture.id + ' conditional rule must not be active');
      conditionalDraftIds.push(node.id);
    } else if (fixture.expected === 'active') {
      assert.equal(Object.hasOwn(node.data, 'conditional'), false, fixture.id + ' L1 durable data is unconditional');
      activeIds.push(node.id);
    } else {
      assert.equal(Object.hasOwn(node.data, 'conditional'), false, fixture.id + ' residual negative has no conditional flag');
      weakDraftIds.push(node.id);
    }
  }
  assert.equal(activeIds.length, 9);
  assert.equal(conditionalDraftIds.length, 11);
  assert.equal(weakDraftIds.length, 29);
  assert.deepEqual([...b.pack.list({ state: 'active' }).map((node) => node.id)].sort(), activeIds.sort());
  const drafts = b.pack.list({ state: 'draft' }).map((node) => node.id).sort();
  assert.deepEqual(drafts, [...conditionalDraftIds, ...weakDraftIds].sort());
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 49);
  assert.equal(b.pack.list({ state: 'superseded' }).length, 0);
  assert.equal(b.pack.list({ state: 'retired' }).length, 0);
  assert.equal(b.graph.listNodes({ typeId: 'memory.fact' }).length, 0);
  assert.equal(b.organizer.status().pending, 0);
});
