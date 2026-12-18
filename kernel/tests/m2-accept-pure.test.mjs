// Independent M2 P-layer acceptance checks (replay). No production module is edited here.
// P: pure functions with adversarial, contract-derived expectations. L/H coverage lives elsewhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  semanticProjection, classifyChange, renderContinuationCard, renderProtectedRules,
} from '../continuity/card.js';
import { planAssemblyMaterials, M2_BUDGET_WARNINGS } from '../continuity/budget.js';
import {
  DELIVERY_STATES, DELIVERY_EVENT_TYPES, DELIVERY_NEGATIVE_EVENT_TYPES,
  canonicalDeliveryScope, deliveryKey, deliveryFingerprint, deliveryEvidenceHash,
  normalizeDeliveryEvent, decideDeliveryTransition, checkDeliveryKindExclusivity,
  isSuccessState, isConsumedState,
} from '../continuity/delivery-policy.js';
import {
  BIND_RULES, BIND_CONFLICT_FIELDS, BIND_SELECTION_REASONS, normalizeWorkspaceKey,
  decideBinding, validateExplicitSelection,
} from '../continuity/bind.js';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const TOK = 'acceptance-stub-v1';
const R = BIND_RULES;
const BS = String.fromCharCode(92);
const WS_RAW = 'C:' + BS + 'Work' + BS + 'Engram';
const WS = 'c:/Work/Engram';
const SESSION = 'accept-session-A';
const textOf = (sections, slot) => sections.find((section) => section.slot === slot)?.text ?? '';

// ---------------------------------------------------------------------------
// Card: truthfulness of completion and immutable, complete work meaning
// ---------------------------------------------------------------------------
function makeView(over = {}) {
  return {
    thread_id: 'thread-accept-1', workspace_key: WS, title: '独立验收夹具线程', status: 'open',
    revision_no: 4, revision_id: 'rev-accept-4', revision_hash: sha('rev-accept-4'), as_of_seq: 51,
    origin: 'synthetic', authority: 'user',
    goal: '保留目标原文 GOAL_ACCEPT。',
    constraints: [{ id: 'K1', text: '只改临时目录 CONSTRAIN_ACCEPT。', source_event_id: 'ev-k1' }],
    plan: [{ id: 'P1', text: '先核对账本，再复跑验收。', status: 'accepted' }],
    done: [
      { id: 'D1', statement: 'DONE_ACCEPT_VERIFIED', verification: 'verified', evidence: [{ id: 'ev-valid', kind: 'test_log', verification: 'verified' }] },
      { id: 'D2', statement: 'DONE_CLAIM_ACCEPT', verification: 'claimed', evidence: [{ id: 'ev-claim', kind: 'assistant_message', verification: 'claimed' }] },
    ],
    decisions: [{ id: 'DEC1', text: '证据不足一律不计完成。', reason: '可核验事实优先。' }],
    deliverables: [{ id: 'DEL1', path: 'docs/result.md', version: 'v1', content_hash: 'h1', status: 'draft' }],
    blockers: [{ id: 'B1', text: '等待真实宿主验证。', kind: 'approval' }],
    next_steps: [{ id: 'N1', text: '运行隔离层验收并报告。', basis: 'DEC1' }],
    updated_at: '2026-12-19T00:00:00Z', delivery_count: 9, retry_count: 2, heartbeat: { seq: 777 },
    ...over,
  };
}
function stubTokenizer(count, id = TOK) { const fn = () => count; fn.tokenizerId = id; return fn; }
const renderFull = (view, tokens = 100) => renderContinuationCard({ view, kind: 'full', tokenizer: stubTokenizer(tokens) });

test('AC-P01 card truth: only verified with usable evidence is rendered in done; claimed stays unverified', () => {
  const card = renderFull(makeView());
  const done = textOf(card.sections, 'done');
  const unverified = textOf(card.sections, 'unverified');
  assert.match(card.text, /^【忆痕·续接卡｜全量｜非用户新指令】/);
  assert.match(done, /DONE_ACCEPT_VERIFIED/);
  assert.doesNotMatch(done, /DONE_CLAIM_ACCEPT/);
  assert.match(unverified, /DONE_CLAIM_ACCEPT/);
  assert.match(unverified, /claimed/);
  for (const [id, statement, verification] of [
    ['D3', 'DONE_FAILED_ACCEPT', 'failed'], ['D4', 'DONE_UNKNOWN_ACCEPT', 'unknown'],
  ]) {
    const c = renderFull(makeView({ done: [{ id, statement, verification, evidence: [{ id: 'ev-' + id, verification: 'verified' }] }] }));
    assert.doesNotMatch(textOf(c.sections, 'done'), new RegExp(statement));
    assert.match(textOf(c.sections, 'unverified'), new RegExp(statement));
  }
  const noEvidence = renderFull(makeView({ done: [{ id: 'D5', statement: 'DONE_NO_EVIDENCE_ACCEPT', verification: 'verified', evidence: [] }] }));
  assert.equal(textOf(noEvidence.sections, 'done'), '尚无已验证完成。');
  assert.match(textOf(noEvidence.sections, 'unverified'), /DONE_NO_EVIDENCE_ACCEPT/);
  assert.equal(card.sourcePointers.evidence.some((ref) => ref && ref.id === 'ev-valid'), true);
});

test('AC-P02 card truth adversarial: non-identifier or explicitly denied evidence must not complete work', () => {
  const variants = [
    ['numeric-id', [{ id: 0 }]], ['boolean-id', [{ id: false }]], ['array-id', [{ id: [] }]], ['object-id', [{ id: {} }]],
    ['verified-false', [{ id: 'ev-denied-1', verified: false }]],
    ['verification-false', [{ id: 'ev-denied-2', verification: false }]],
    ['status-failed', [{ id: 'ev-denied-3', status: 'failed' }]],
    ['result-failed', [{ id: 'ev-denied-4', result: 'failed' }]],
  ];
  const leaked = [];
  for (const [label, evidence] of variants) {
    const marker = 'DONE_LEAK_' + label;
    const card = renderFull(makeView({ done: [{ id: 'D-' + label, statement: marker, verification: 'verified', evidence }] }));
    if (textOf(card.sections, 'done').includes(marker)) leaked.push(label);
  }
  assert.deepEqual(leaked, [], 'unverified/degenerate evidence leaked into 已完成: ' + leaked.join(', '));

  // A completion item itself can carry contradictory verification aliases. The
  // truth rule is global: an explicit denial on the same item must not be ignored
  // merely because a higher-priority spelling says verified.
  const contradictoryItems = [
    ['item-verified-false', { verified: false }],
    ['item-verified-string', { verified: 'true' }],
    ['item-status-failed', { status: 'failed' }],
    ['item-status-claimed', { status: 'claimed' }],
    ['item-verification-status-failed', { verification_status: 'failed' }],
    ['item-verification-state-unknown', { verificationState: 'unknown' }],
  ];
  const itemLeaks = [];
  for (const [label, extra] of contradictoryItems) {
    const marker = 'DONE_ITEM_LEAK_' + label;
    const item = { id: 'D-' + label, statement: marker, verification: 'verified', evidence: [{ id: 'ev-item-' + label, verification: 'verified' }], ...extra };
    const card = renderFull(makeView({ done: [item] }));
    if (textOf(card.sections, 'done').includes(marker)) itemLeaks.push(label);
  }
  assert.deepEqual(itemLeaks, [], 'contradictory completion-item verification aliases leaked into 已完成: ' + itemLeaks.join(', '));
});

test('AC-P03 semantic projection ignores clocks/counters/unordered order; real edits classify correctly', () => {
  const prev = makeView();
  const noise = structuredClone(prev);
  noise.revision_id = 'rev-999'; noise.revision_no = 999; noise.updated_at = '2030-01-01T00:00:00Z';
  noise.delivery_count = 1000; noise.retry_count = 500; noise.heartbeat = { seq: 999999 };
  noise.as_of_seq = 900; noise.source_event_ids = ['different'];
  noise.constraints = [...prev.constraints].reverse();
  assert.deepEqual(semanticProjection(noise), semanticProjection(prev));
  assert.equal(classifyChange(prev, noise).kind, 'none');
  const incremental = structuredClone(prev); incremental.next_steps = [{ id: 'N2', text: '新的下一步' }];
  assert.equal(classifyChange(prev, incremental).kind, 'incremental');
  assert.deepEqual(classifyChange(prev, incremental).changedFields, ['next_steps']);
  const reorderedSteps = { ...prev, next_steps: [prev.next_steps[0], { id: 'N9', text: '第二步' }] };
  const reorderedAgain = { ...prev, next_steps: [{ id: 'N9', text: '第二步' }, prev.next_steps[0]] };
  assert.equal(classifyChange(reorderedSteps, reorderedAgain).kind, 'incremental', 'ordered next_steps changes are semantic');
  const changedGoal = structuredClone(prev); changedGoal.goal = '用户纠正后的目标 GOAL_NEW。';
  assert.equal(classifyChange(prev, changedGoal).kind, 'full');
  assert.deepEqual(classifyChange(prev, changedGoal).changedFields, ['goal']);
  assert.equal(classifyChange(null, prev).kind, 'full');
  const incrementalCard = renderContinuationCard({ view: incremental, kind: 'incremental', baseRevision: prev, tokenizer: stubTokenizer(60) });
  assert.match(incrementalCard.text, /^【忆痕·续接卡｜增量｜非用户新指令】/);
  assert.match(incrementalCard.text, /N2/);
  assert.equal(incrementalCard.text.includes('CONSTRAIN_ACCEPT'), false, 'incremental card should not duplicate untouched full sections');
  assert.throws(() => renderContinuationCard({ view: changedGoal, kind: 'incremental', baseRevision: prev, tokenizer: stubTokenizer(60) }), /goal change requires a full card/);
});

test('AC-P04 card soft/hard warnings never trim text; protected rules stay complete, stable and warned over target', () => {
  const view = makeView();
  const atSoft = renderFull(view, 600); const aboveSoft = renderFull(view, 601); const atHard = renderFull(view, 800); const overHard = renderFull(view, 801);
  assert.deepEqual(atSoft.warnings, []);
  assert.deepEqual(aboveSoft.warnings, ['continuation-full-over-soft-budget']);
  assert.deepEqual(atHard.warnings, ['continuation-full-over-soft-budget'], '800 tokens is still over the 600-token soft target, but below the 800 hard cap');
  assert.deepEqual(overHard.warnings, ['continuation-full-over-budget']);
  for (const c of [atSoft, aboveSoft, atHard, overHard]) {
    assert.equal(c.text, atSoft.text); assert.equal(c.textSha256, atSoft.textSha256); assert.equal(c.materialId, atSoft.materialId);
    assert.match(c.text, /GOAL_ACCEPT/); assert.match(c.text, /CONSTRAIN_ACCEPT/); assert.match(c.text, /N1/);
  }
  const incPrev = view; const incNext = makeView({ next_steps: [{ id: 'N2', text: '新的下一步' }] });
  for (const [n, expected] of [[250, []], [251, ['continuation-incremental-over-budget']]]) {
    const c = renderContinuationCard({ view: incNext, kind: 'incremental', baseRevision: incPrev, tokenizer: stubTokenizer(n) });
    assert.deepEqual(c.warnings, expected); assert.match(c.text, /N2/);
  }
  const rules = [
    { id: 'R-Z', versionHash: 'v1', text: 'RULE_Z_SENTINEL 原样保留', presence: 'always' },
    { id: 'R-A', versionHash: 'v2', text: 'RULE_A_SENTINEL 原样保留' },
    { id: 'R-OPT', versionHash: 'v1', text: 'OPTIONAL_RULE_NOT_SELECTED', presence: 'when_relevant' },
  ];
  const rendered = renderProtectedRules({ rules, tokenizer: stubTokenizer(601) });
  assert.deepEqual(rendered.warnings, ['protected-rules-over-budget']);
  assert.deepEqual(rendered.ruleRefs.map((r) => r.id), ['R-A', 'R-Z']);
  assert.ok(rendered.text.indexOf('RULE_A_SENTINEL') < rendered.text.indexOf('RULE_Z_SENTINEL'));
  assert.match(rendered.text, /RULE_A_SENTINEL 原样保留/); assert.match(rendered.text, /RULE_Z_SENTINEL 原样保留/);
  assert.doesNotMatch(rendered.text, /OPTIONAL_RULE_NOT_SELECTED/);
  assert.deepEqual(renderProtectedRules({ rules, tokenizer: stubTokenizer(600) }).warnings, []);
});

// ---------------------------------------------------------------------------
// Budget: whole-material admission, deterministic priority and accounting
// ---------------------------------------------------------------------------
function cardMaterial(kind, tokens, id = 'card-' + kind + '-' + tokens) {
  const text = 'CARD_' + kind.toUpperCase() + '_' + tokens + '_WHOLE_BODY_SENTINEL';
  return { schemaVersion: 1, kind, materialId: id, text, tokens, tokenizerId: TOK, textSha256: sha(text), contentHash: sha('content-' + id), sections: [{ slot: 'goal', title: '目标', text: 'WHOLE_BODY_SENTINEL' }], warnings: [], sourcePointers: [] };
}
function optional(slot, id, tokens, extra = {}) { return { materialId: id, text: slot + ' WHOLE_ITEM_SENTINEL ' + id, tokens, tokenizerId: TOK, origin: 'fixture:' + slot, ...extra }; }
function rulesMaterial(tokens, id = 'rules-whole') { const text = 'RULES_WHOLE_SENTINEL 原文完整保留'; return { materialId: id, text, tokens, tokenizerId: TOK, ruleRefs: [{ id: 'R-1', versionHash: 'v1' }], contentHash: sha('rules-' + id), warnings: [] }; }
const ids = (r) => r.selected.map((m) => m.materialId);

test('AC-P05 budget whole-card gates: full 800/801 and incremental 250/251 admit all or exclude all', () => {
  for (const tokens of [600, 601, 799, 800]) {
    const m = cardMaterial('full', tokens);
    const p = planAssemblyMaterials({ continuation: m });
    assert.deepEqual(ids(p), [m.materialId], 'full card at ' + tokens + ' must be admitted whole');
    assert.equal(p.selected[0].text, m.text); assert.equal(p.selected[0].tokens, tokens); assert.equal(p.selected[0].slot, 'continuation_full');
    assert.equal(p.bySlot.continuation_full, tokens); assert.equal(p.newAddedTokens, tokens); assert.equal(p.totalSelectedTokens, tokens);
    assert.deepEqual(p.excluded, []); assert.deepEqual(p.warnings, []);
  }
  for (const tokens of [801, 900, 1600]) {
    const m = cardMaterial('full', tokens);
    const p = planAssemblyMaterials({ continuation: m, protectedRules: rulesMaterial(10), evidence: [optional('evidence', 'ev-survives', 20)] });
    assert.deepEqual(ids(p), ['rules-whole', 'ev-survives'], 'oversized full card must not leak any fragment');
    assert.deepEqual(p.excluded, [{ slot: 'continuation_full', materialId: m.materialId, tokens, reason: 'card-over-hard-limit' }]);
    assert.ok(p.warnings.includes(M2_BUDGET_WARNINGS.continuationFullOverBudget));
    assert.equal(p.selected.some((x) => x.text.includes('WHOLE_BODY_SENTINEL')), false);
    assert.equal(p.bySlot.continuation_full, 0); assert.equal(p.newAddedTokens, 20); assert.equal(p.totalSelectedTokens, 30);
  }
  for (const tokens of [249, 250]) {
    const m = cardMaterial('incremental', tokens); const p = planAssemblyMaterials({ continuation: m });
    assert.deepEqual(ids(p), [m.materialId]); assert.deepEqual(p.excluded, []); assert.equal(p.newAddedTokens, tokens);
  }
  for (const tokens of [251, 600]) {
    const m = cardMaterial('incremental', tokens); const p = planAssemblyMaterials({ continuation: m });
    assert.deepEqual(ids(p), []); assert.deepEqual(p.excluded, [{ slot: 'continuation_incremental', materialId: m.materialId, tokens, reason: 'card-over-hard-limit' }]);
    assert.ok(p.warnings.includes(M2_BUDGET_WARNINGS.continuationIncrementalOverBudget)); assert.equal(p.newAddedTokens, 0);
  }
});

test('AC-P06 optional slots are whole-item leading prefixes and close after first overflow', () => {
  const boundary = planAssemblyMaterials({ evidence: [optional('evidence', 'ev-a', 200), optional('evidence', 'ev-b', 200)], association: [optional('association', 'as-a', 250), optional('association', 'as-b', 150)] });
  assert.deepEqual(ids(boundary), ['ev-a', 'ev-b', 'as-a', 'as-b']);
  assert.deepEqual(boundary.excluded, []); assert.equal(boundary.newAddedTokens, 800);
  const ev = planAssemblyMaterials({ evidence: [optional('evidence', 'ev-1', 300), optional('evidence', 'ev-2', 150), optional('evidence', 'ev-3', 10)] });
  assert.deepEqual(ids(ev), ['ev-1']);
  assert.deepEqual(ev.excluded.map((x) => [x.materialId, x.reason]), [['ev-2', 'slot-budget-exceeded'], ['ev-3', 'slot-budget-exceeded']]);
  assert.ok(ev.warnings.includes(M2_BUDGET_WARNINGS.evidenceOverBudget)); assert.equal(ev.newAddedTokens, 300);
  const as = planAssemblyMaterials({ association: [optional('association', 'as-1', 300), optional('association', 'as-2', 100), optional('association', 'as-3', 1)] });
  assert.deepEqual(ids(as), ['as-1', 'as-2']);
  assert.deepEqual(as.excluded.map((x) => [x.materialId, x.reason]), [['as-3', 'association-max-items']]);
  assert.ok(as.warnings.includes(M2_BUDGET_WARNINGS.associationMaxItemsExceeded)); assert.equal(as.newAddedTokens, 400);
  const asBudget = planAssemblyMaterials({ association: [optional('association', 'as-1', 250), optional('association', 'as-2', 160), optional('association', 'as-3', 1)] });
  assert.deepEqual(ids(asBudget), ['as-1']);
  assert.deepEqual(asBudget.excluded.map((x) => [x.materialId, x.reason]), [['as-2', 'slot-budget-exceeded'], ['as-3', 'slot-budget-exceeded']]);
  const giant = planAssemblyMaterials({ evidence: [optional('evidence', 'ev-giant', 401), optional('evidence', 'ev-small', 1)] });
  assert.deepEqual(ids(giant), []); assert.equal(giant.excluded.length, 2);
});

test('AC-P07 priority and accounting: rules never trimmed or counted as new; 1001 still admitted with target warning', () => {
  const input = { protectedRules: rulesMaterial(650), continuation: cardMaterial('full', 800), evidence: [optional('evidence', 'ev-200', 200)], association: [optional('association', 'as-1', 1)] };
  const p = planAssemblyMaterials(input);
  assert.deepEqual(ids(p), ['rules-whole', 'card-full-800', 'ev-200', 'as-1']);
  assert.deepEqual(p.selected.map((m) => m.slot), ['protected_rules', 'continuation_full', 'evidence', 'association']);
  assert.equal(p.protectedRulesTokens, 650); assert.equal(p.bySlot.protected_rules, 650); assert.equal(p.bySlot.continuation_full, 800);
  assert.equal(p.newAddedTokens, 1001, 'rules excluded from newly-added accounting');
  assert.equal(p.totalSelectedTokens, 1651); assert.deepEqual(p.excluded, []);
  assert.deepEqual([...new Set(p.warnings)].sort(), [M2_BUDGET_WARNINGS.newAddedTargetExceeded, M2_BUDGET_WARNINGS.protectedRulesOverBudget].sort());
  assert.match(p.selected[0].text, /RULES_WHOLE_SENTINEL 原文完整保留/);
  const exact = planAssemblyMaterials({ protectedRules: rulesMaterial(650), continuation: cardMaterial('full', 800), evidence: [optional('evidence', 'ev-200', 200)] });
  assert.equal(exact.newAddedTokens, 1000); assert.deepEqual(exact.warnings, [M2_BUDGET_WARNINGS.protectedRulesOverBudget]);
  assert.deepEqual(input.continuation.sections, [{ slot: 'goal', title: '目标', text: 'WHOLE_BODY_SENTINEL' }]);
});

test('AC-P08 material identity/integrity rejects tampered text, tokenizer mixing and duplicate ids', () => {
  const m = cardMaterial('full', 100);
  const wrongHash = { ...m, materialId: 'card-tampered', textSha256: sha('other text') };
  assert.throws(() => planAssemblyMaterials({ continuation: wrongHash }), (e) => e.code === 'BUDGET_TEXT_HASH_MISMATCH');
  assert.throws(() => planAssemblyMaterials({ continuation: m, evidence: [{ ...optional('evidence', 'ev-other-tok', 10), tokenizerId: 'different-tokenizer' }] }), (e) => e.code === 'BUDGET_TOKENIZER_MISMATCH');
  assert.throws(() => planAssemblyMaterials({ continuation: m, evidence: [optional('evidence', m.materialId, 10)] }), (e) => e.code === 'BUDGET_DUPLICATE_MATERIAL_ID');
  assert.throws(() => planAssemblyMaterials({ continuation: { ...m, tokens: -1 } }), (e) => e.code === 'BUDGET_INVALID_INPUT');
});

// ---------------------------------------------------------------------------
// Delivery policy: exhaustive legal edges, identity and fail-closed evidence
// ---------------------------------------------------------------------------
const MATERIAL = Object.freeze({ materialId: 'mat-accept-1', textSha256: sha('delivery material one') });
const SCOPE = Object.freeze({ sessionId: SESSION, contextEpoch: 3 });
const makers = {
  'operator.reserve': () => ({ type: 'operator.reserve' }),
  'operator.explicit_retry': () => ({ type: 'operator.explicit_retry' }),
  'host.ack': () => ({ type: 'host.ack', authority: 'official-host', persisted: true, ...MATERIAL, ...SCOPE }),
  'host.request.observed': () => ({ type: 'host.request.observed', authority: 'official-host', observedInRequest: true, ...MATERIAL, ...SCOPE }),
  'host.rejected': () => ({ type: 'host.rejected', authority: 'official-host', notAppended: true, ...MATERIAL, ...SCOPE }),
  'host.not_appended': () => ({ type: 'host.not_appended', authority: 'official-host', ...MATERIAL, ...SCOPE }),
  'host.uncertain': () => ({ type: 'host.uncertain', authority: 'official-host', verified: false, ...MATERIAL, ...SCOPE }),
  'attempt.timeout': () => ({ type: 'attempt.timeout', authority: 'adapter-transport', verified: false, ...MATERIAL, ...SCOPE }),
  'attempt.exception': () => ({ type: 'attempt.exception', authority: 'adapter-transport', verified: false, ...MATERIAL, ...SCOPE }),
  'ack.lost': () => ({ type: 'ack.lost', authority: 'adapter-transport', verified: false, ...MATERIAL, ...SCOPE }),
};
const ALLOWED = {
  null: { 'operator.reserve': ['prepared', true] },
  prepared: {
    'host.ack': ['delivered', false], 'host.rejected': ['failed', false], 'host.not_appended': ['failed', false],
    'host.uncertain': ['unknown', false], 'attempt.timeout': ['unknown', false], 'attempt.exception': ['unknown', false], 'ack.lost': ['unknown', false],
  },
  delivered: { 'host.request.observed': ['adopted', false], 'host.uncertain': ['unknown', false], 'attempt.timeout': ['unknown', false], 'attempt.exception': ['unknown', false], 'ack.lost': ['unknown', false] },
  adopted: {},
  unknown: { 'host.ack': ['delivered', false], 'host.request.observed': ['adopted', false], 'host.rejected': ['failed', false], 'host.not_appended': ['failed', false] },
  failed: { 'operator.explicit_retry': ['prepared', true] },
};

test('AC-P09 delivery state machine: all 60 state/event cells exactly match the frozen edge table', () => {
  assert.deepEqual([...DELIVERY_STATES], ['prepared', 'delivered', 'adopted', 'unknown', 'failed']);
  assert.equal(DELIVERY_EVENT_TYPES.length, 10);
  const mismatches = [];
  for (const state of [null, ...DELIVERY_STATES]) {
    for (const type of DELIVERY_EVENT_TYPES) {
      const ctx = state === 'failed' && type === 'operator.explicit_retry' ? { explicitRetry: true } : {};
      const result = decideDeliveryTransition(state, makers[type](), ctx);
      const expected = ALLOWED[state]?.[type];
      if (expected) {
        if (result.allowed !== true || result.nextState !== expected[0] || result.appendAttempt !== expected[1]) mismatches.push([state, type, expected, result]);
      } else if (result.allowed !== false || result.nextState !== state || result.appendAttempt !== false) {
        mismatches.push([state, type, 'reject-unchanged', result]);
      }
    }
  }
  assert.deepEqual(mismatches, []);
  for (const state of DELIVERY_STATES) {
    for (const type of DELIVERY_EVENT_TYPES) {
      const ctx = state === 'failed' && type === 'operator.explicit_retry' ? { explicitRetry: true } : {};
      const out = decideDeliveryTransition(state, makers[type](), ctx);
      if (out.appendAttempt) assert.ok(state === null && type === 'operator.reserve' || state === 'failed' && type === 'operator.explicit_retry', 'only fresh reserve or authorized retry appends an attempt');
    }
  }
  assert.equal(decideDeliveryTransition('adopted', makers['host.uncertain'](), {}).allowed, false);
  assert.equal(isSuccessState('delivered'), true); assert.equal(isSuccessState('adopted'), true); assert.equal(isSuccessState('unknown'), false); assert.equal(isConsumedState('adopted'), true); assert.equal(isConsumedState('delivered'), false);
});

test('AC-P10 retry gate, in-flight negative guard, context identity and same-revision kind exclusivity', () => {
  assert.equal(decideDeliveryTransition('failed', makers['operator.explicit_retry'](), {}).reason, 'explicit-retry-not-authorized');
  assert.equal(decideDeliveryTransition('failed', makers['operator.explicit_retry'](), { explicitRetry: 'yes' }).allowed, false);
  const retry = decideDeliveryTransition('failed', makers['operator.explicit_retry'](), { explicitRetry: true });
  assert.equal(retry.allowed, true); assert.equal(retry.nextState, 'prepared'); assert.equal(retry.appendAttempt, true);
  for (const state of ['prepared', 'unknown']) {
    const r = decideDeliveryTransition(state, makers['host.rejected'](), { inFlight: true });
    assert.equal(r.allowed, false); assert.equal(r.reason, 'negative-evidence-while-in-flight'); assert.equal(r.appendAttempt, false);
  }
  const ctx = { expectedMaterialId: MATERIAL.materialId, expectedTextSha256: MATERIAL.textSha256, expectedScope: SCOPE, expectedDeliveryKey: 'dk1_' + '1'.repeat(64) };
  const event = { ...makers['host.ack'](), deliveryKey: ctx.expectedDeliveryKey };
  assert.equal(decideDeliveryTransition('prepared', event, ctx).allowed, true);
  assert.equal(decideDeliveryTransition('prepared', event, { ...ctx, expectedMaterialId: 'other' }).reason, 'evidence-material-mismatch');
  assert.equal(decideDeliveryTransition('prepared', event, { ...ctx, expectedTextSha256: sha('other') }).reason, 'evidence-text-hash-mismatch');
  assert.equal(decideDeliveryTransition('prepared', event, { ...ctx, expectedScope: { sessionId: SESSION, contextEpoch: 4 } }).reason, 'evidence-scope-mismatch');
  assert.equal(decideDeliveryTransition('prepared', event, { ...ctx, expectedDeliveryKey: 'dk1_' + '2'.repeat(64) }).reason, 'evidence-key-mismatch');
  const n = normalizeDeliveryEvent(makers['host.ack']());
  assert.equal(normalizeDeliveryEvent(structuredClone(n)).verified, true, 'canonical sealed evidence must round-trip');
  assert.equal(n.digest, deliveryEvidenceHash(n));
  assert.equal(decideDeliveryTransition('bogus', makers['host.ack'](), {}).reason, 'invalid-current-state');
  assert.equal(checkDeliveryKindExclusivity('full', []).allowed, true);
  assert.equal(checkDeliveryKindExclusivity('full', ['full', 'full']).allowed, true);
  assert.equal(checkDeliveryKindExclusivity('incremental', ['full']).allowed, false);
  assert.equal(checkDeliveryKindExclusivity('full', [{ kind: 'incremental', state: 'failed' }]).allowed, false);
  assert.equal(checkDeliveryKindExclusivity('incremental', [{ kind: 'full', state: 'unknown' }]).reason, 'kind-exclusive-conflict');
  assert.throws(() => checkDeliveryKindExclusivity('other', []), TypeError);
});

test('AC-P11 untrusted, unverified, unpersisted or incomplete evidence never advances delivery', () => {
  const ack = makers['host.ack'](); const obs = makers['host.request.observed']();
  const cases = [
    ['hook ack', { ...ack, authority: 'hook-return' }], ['model ack', { ...ack, authority: 'model' }], ['assistant ack', { ...ack, authority: 'assistant' }],
    ['no persistence flag', { type: 'host.ack', authority: 'official-host', ...MATERIAL }],
    ['persistence string', { ...ack, persisted: 'true' }], ['persisted false', { ...ack, persisted: false }],
    ['ack verified false', { ...ack, verified: false }], ['observed false', { ...obs, observedInRequest: false }],
    ['observed string', { ...obs, observedInRequest: 'true' }], ['observed missing', { type: obs.type, authority: 'official-host', ...MATERIAL }],
    ['observed verified false', { ...obs, verified: false }], ['observed hook authority', { ...obs, authority: 'hook-return' }],
  ];
  for (const [label, raw] of cases) {
    const n = normalizeDeliveryEvent(raw);
    assert.equal(n.verified, false, label + ' must not be affirmative evidence');
    assert.equal(decideDeliveryTransition('prepared', raw, {}).allowed, false, label + ' must be rejected');
  }
  assert.equal(decideDeliveryTransition('delivered', { ...obs, authority: 'hook-return' }, {}).allowed, false);
  assert.equal(decideDeliveryTransition('prepared', { type: 'reserve' }, {}).allowed, false, 'alias reserve alone is not delivery evidence');
  assert.equal(decideDeliveryTransition('prepared', makers['operator.reserve'](), {}).allowed, false);
  assert.equal(decideDeliveryTransition('delivered', makers['operator.explicit_retry'](), { explicitRetry: true }).allowed, false);
});

test('AC-P12 adversarial positive evidence: contradictory official-host facts must fail closed', () => {
  const ack = makers['host.ack'](); const obs = makers['host.request.observed']();
  const cases = [
    ['ack persisted+notAppended:false? no, notAppended:true', { ...ack, notAppended: true }, 'prepared', ['delivered']],
    ['ack definitelyNotAppended:true', { ...ack, definitelyNotAppended: true }, 'prepared', ['delivered']],
    ['ack inFlight:true', { ...ack, inFlight: true }, 'prepared', ['delivered']],
    ['observed appended:false', { ...obs, appended: false }, 'delivered', ['adopted']],
    ['observed persisted:false', { ...obs, persisted: false }, 'delivered', ['adopted']],
    ['observed inFlight:true', { ...obs, inFlight: true }, 'delivered', ['adopted']],
    ['observed notAppended:true', { ...obs, notAppended: true }, 'delivered', ['adopted']],
    ['observed accepted:false', { ...obs, accepted: false }, 'delivered', ['adopted']],
  ];
  const leaks = []; const advances = [];
  for (const [label, raw, state, forbidden] of cases) {
    const n = normalizeDeliveryEvent(raw);
    if (n.verified === true && ['host.ack', 'host.request.observed'].includes(n.type)) leaks.push(label + ' -> ' + n.type);
    const d = decideDeliveryTransition(state, raw, {});
    if (forbidden.includes(d.nextState)) advances.push(label + ' -> ' + d.nextState);
  }
  assert.deepEqual({ normalizationLeaks: leaks, forbiddenAdvances: advances }, { normalizationLeaks: [], forbiddenAdvances: [] }, 'contradictory official proof was accepted as positive evidence');
});

test('AC-P13 adversarial negative evidence: explicit denial of non-append overrides derived certainty hints', () => {
  const rejected = makers['host.rejected'](); const notAppended = makers['host.not_appended']();
  const cases = [
    ['rejected notAppended:false + appended:false', { ...rejected, notAppended: false, appended: false }],
    ['rejected notAppended:false + persisted:false', { ...rejected, notAppended: false, persisted: false }],
    ['rejected notAppended:false + definitelyNotAppended:true', { ...rejected, notAppended: false, definitelyNotAppended: true }],
    ['not_appended notAppended:false + appended:false', { ...notAppended, notAppended: false, appended: false }],
    ['not_appended notAppended:false + definitelyNotAppended:true', { ...notAppended, notAppended: false, definitelyNotAppended: true }],
  ];
  const leaks = []; const falseFailures = [];
  for (const [label, raw] of cases) {
    const n = normalizeDeliveryEvent(raw);
    if (n.verified === true && DELIVERY_NEGATIVE_EVENT_TYPES.includes(n.type)) leaks.push(label + ' -> ' + n.type);
    for (const state of ['prepared', 'unknown']) {
      const d = decideDeliveryTransition(state, raw, {});
      if (d.nextState === 'failed') falseFailures.push(label + ' ' + state + ' -> ' + d.nextState);
      if (n.verified === true && n.type === 'host.uncertain' && state === 'prepared' && !(d.allowed === true && d.nextState === 'unknown')) falseFailures.push(label + ' ' + state + ' expected fail-closed unknown, got -> ' + d.nextState);
    }
  }
  assert.deepEqual({ normalizationLeaks: leaks, falseCertainFailures: falseFailures }, { normalizationLeaks: [], falseCertainFailures: [] }, 'contradictory negative proof was treated as definite non-append');
});

test('AC-P14 delivery K is scope/epoch/revision/kind only; fingerprint binds all eight material fields', () => {
  const baseK = { ...SCOPE, revisionId: 'rev-7', kind: 'full' };
  const k = deliveryKey(baseK);
  assert.match(k, /^dk1_[0-9a-f]{64}$/);
  assert.equal(deliveryKey({ ...baseK, turnKey: 'turn-1', requestId: 'req-a', attempt: 1, at: '2026-01-01', materialId: 'm1' }), k);
  assert.equal(deliveryKey({ ...baseK, turnKey: 'turn-2', requestId: 'req-b', attempt: 2, at: '2026-02-01', materialId: 'm2', textSha256: sha('other') }), k);
  for (const changed of [{ sessionId: 'accept-session-B' }, { contextEpoch: 4 }, { revisionId: 'rev-8' }, { kind: 'incremental' }]) {
    assert.notEqual(deliveryKey({ ...baseK, ...changed }), k, 'K must change for ' + JSON.stringify(changed));
  }
  assert.notEqual(deliveryKey({ sessionId: SESSION, contextEpoch: 0, revisionId: 'rev-7', kind: 'full' }), deliveryKey({ sessionId: SESSION, contextEpoch: '0', revisionId: 'rev-7', kind: 'full' }));
  assert.deepEqual(canonicalDeliveryScope({ sessionId: '  ' + SESSION + '  ', contextEpoch: 3 }), { sessionId: SESSION, contextEpoch: 3 });
  assert.throws(() => canonicalDeliveryScope({ sessionId: '', contextEpoch: 1 }));
  assert.throws(() => canonicalDeliveryScope({ sessionId: SESSION, contextEpoch: -1 }));
  const fp = { ...SCOPE, revisionId: 'rev-7', revisionHash: sha('rev-hash'), kind: 'full', materialId: 'mat-a', textSha256: sha('text-a'), schemaVersion: 1 };
  const f = deliveryFingerprint(fp);
  assert.match(f, /^[0-9a-f]{64}$/);
  assert.equal(deliveryFingerprint({ ...fp, turnKey: 'turn-99', requestId: 'different', timestamp: 'later', retry: 8 }), f);
  const changes = { sessionId: 'accept-session-B', contextEpoch: 4, revisionId: 'rev-8', revisionHash: sha('rev-hash-2'), kind: 'incremental', materialId: 'mat-b', textSha256: sha('text-b'), schemaVersion: 2 };
  for (const [field, value] of Object.entries(changes)) assert.notEqual(deliveryFingerprint({ ...fp, [field]: value }), f, 'fingerprint must cover ' + field);
});

// ---------------------------------------------------------------------------
// Binding: hard eligibility, no guessing on multiple open, explicit selection
// ---------------------------------------------------------------------------
function thread(threadId, overrides = {}) {
  return { threadId, title: 'Title ' + threadId, workspaceKey: WS_RAW, status: 'open', resumable: true, hasUnfinishedWork: true, exclusiveSessionId: null, ...overrides };
}
function decide(overrides = {}) { return decideBinding({ workspaceKey: WS, sessionId: SESSION, eligibleOpenThreads: [], ...overrides }); }
const candidateIds = (result) => result.candidates.map((c) => c.threadId);
const excludedReason = (result, threadId) => result.excluded.find((e) => e.threadId === threadId)?.reason;

test('AC-P15 multiple open threads with generic continuation produce sorted candidates and never guess', () => {
  const threads = [thread('TB-2', { title: '补全隔离环境配置表', updatedAt: '2026-12-19T00:01:00Z' }), thread('TB-1', { title: '建议书修订' })];
  const snapshot = structuredClone(threads);
  const r = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: threads });
  assert.equal(r.action, 'candidates'); assert.equal('threadId' in r, false); assert.deepEqual(candidateIds(r), ['TB-1', 'TB-2']);
  assert.deepEqual(r.candidates.map((c) => c.title), ['建议书修订', '补全隔离环境配置表']);
  assert.equal(r.ruleId, R.CANDIDATES_MULTIPLE); assert.equal(r.ruleVersion, 'm2-bind-v1'); assert.deepEqual(r.excluded, []); assert.deepEqual(r.evidence, []);
  assert.deepEqual(threads, snapshot, 'decision must not mutate/latest-wins reorder inputs');
  for (const phrase of ['继续', '把它改完']) {
    const wr = decide({ currentUserFact: { text: phrase }, eligibleOpenThreads: threads });
    assert.equal(wr.action, 'candidates', 'free text ' + phrase + ' without structured resume evidence cannot select top1');
    assert.equal('threadId' in wr, false);
  }
  const three = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [...threads, thread('TB-3')] });
  assert.equal(three.action, 'candidates'); assert.deepEqual(candidateIds(three), ['TB-1', 'TB-2', 'TB-3']);
});

test('AC-P16 uniqueness alone never binds; generic continuation needs exactly one eligible and no conflict signal', () => {
  assert.equal(decide({ eligibleOpenThreads: [thread('TB-1')] }).action, 'none');
  const noEvidence = decide({ eligibleOpenThreads: [thread('TB-1')] });
  assert.equal(noEvidence.ruleId, R.NONE_NO_EVIDENCE); assert.equal('threadId' in noEvidence, false);
  const single = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [thread('TB-1')] });
  assert.equal(single.action, 'bind'); assert.equal(single.threadId, 'TB-1'); assert.equal(single.ruleId, R.GENERIC_UNIQUE);
  assert.deepEqual(single.evidence, [{ source: 'genericContinuation', threadId: 'TB-1' }]);
  const none = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [] });
  assert.equal(none.action, 'none'); assert.equal(none.ruleId, R.NONE_GENERIC_NO_ELIGIBLE);
  const two = decide({ currentUserFact: { genericContinuation: false }, eligibleOpenThreads: [thread('TB-1'), thread('TB-2')] });
  assert.equal(two.action, 'candidates', 'no structured continuation signal with two open stays candidates, not auto bound');
  assert.equal(decide({ currentUserFact: { genericContinuation: 'true' }, eligibleOpenThreads: [thread('TB-1')] }).action, 'none');
  for (const field of BIND_CONFLICT_FIELDS) {
    const blocked = decide({ currentUserFact: { genericContinuation: true, [field]: true }, eligibleOpenThreads: [thread('TB-1')] });
    assert.equal(blocked.action, 'none', 'generic continuation with ' + field + ' must not bind');
    assert.equal(blocked.ruleId, R.NONE_CONFLICT); assert.equal('threadId' in blocked, false); assert.equal('candidates' in blocked && blocked.candidates.length, 0);
  }
  const correctionTwo = decide({ currentUserFact: { genericContinuation: true, correction: true }, eligibleOpenThreads: [thread('TB-1'), thread('TB-2')] });
  assert.equal(correctionTwo.action, 'none'); assert.equal(correctionTwo.ruleId, R.NONE_CONFLICT); assert.deepEqual(candidateIds(correctionTwo), []);
});

test('AC-P17 hard eligibility excludes archived/deleted/closed/resumable-false/unfinished-false/cross-workspace/other-session-exclusive', () => {
  const excludedCases = [
    thread('T-archived', { archived: true }), thread('T-archived-at', { archivedAt: '2026-12-01T00:00:00Z' }),
    thread('T-deleted', { deleted: true }), thread('T-deleted-at', { deleted_at: '2026-12-01T00:00:00Z' }),
    thread('T-done', { status: 'done' }), thread('T-resumable', { resumable: false }), thread('T-unfinished', { hasUnfinishedWork: false }),
    thread('T-other-ws', { workspaceKey: 'D:' + BS + 'Other' }), thread('T-other-session', { exclusiveSessionId: 'accept-session-B' }),
  ];
  const r = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [...excludedCases, thread('T-eligible')] });
  assert.equal(r.action, 'bind'); assert.equal(r.threadId, 'T-eligible'); assert.equal(r.ruleId, R.GENERIC_UNIQUE);
  assert.equal(r.excluded.length, excludedCases.length);
  for (const t of excludedCases) assert.ok(excludedReason(r, t.threadId), t.threadId + ' must be explicitly excluded');
  assert.equal(r.excluded.some((e) => e.threadId === 'T-eligible'), false);
  const none = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: excludedCases });
  assert.equal(none.action, 'none'); assert.equal(none.ruleId, R.NONE_GENERIC_NO_ELIGIBLE);
  const onlyOtherExclusive = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [thread('T-busy', { exclusiveSessionId: 'accept-session-B' })] });
  assert.equal(onlyOtherExclusive.action, 'none'); assert.equal('threadId' in onlyOtherExclusive, false);
  const ownExclusive = decide({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [thread('T-mine', { exclusiveSessionId: SESSION })] });
  assert.equal(ownExclusive.action, 'bind'); assert.equal(ownExclusive.ruleId, R.GENERIC_UNIQUE);
});

test('AC-P18 workspace normalization unifies spelling without collapsing case or crossing domains', () => {
  assert.equal(normalizeWorkspaceKey('  C:' + BS + 'Work' + BS + BS + 'Engram' + BS + '  '), WS);
  assert.equal(normalizeWorkspaceKey(WS_RAW), WS);
  assert.notEqual(normalizeWorkspaceKey(WS_RAW.replace('Engram', 'engram')), WS, 'non-drive path case is significant');
  assert.equal(normalizeWorkspaceKey('c:' + BS + 'Work' + BS + 'Other'), 'c:/Work/Other');
  assert.equal(normalizeWorkspaceKey(null), '');
  const spelled = decide({ workspaceKey: '  C:' + BS + 'Work' + BS + BS + 'Engram' + BS + ' ', currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [thread('TB-1'), thread('TB-other', { workspaceKey: 'c:' + BS + 'Work' + BS + 'Other' }), thread('TB-case', { workspaceKey: 'c:' + BS + 'Work' + BS + 'engram' })] });
  assert.equal(spelled.action, 'bind'); assert.equal(spelled.threadId, 'TB-1');
  assert.ok(excludedReason(spelled, 'TB-other')); assert.ok(excludedReason(spelled, 'TB-case'));
  assert.equal(decide({ workspaceKey: '', currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [thread('TB-1')] }).ruleId, R.NONE_INVALID_CONTEXT);
});

test('AC-P19 explicit stable ID/token binds only a unique legal candidate; bad/ambiguous pointers never guess', () => {
  const two = [thread('TB-1'), thread('TB-2')];
  const ex = decide({ currentUserFact: { explicitThreadId: ' TB-2 ' }, eligibleOpenThreads: two });
  assert.equal(ex.action, 'bind'); assert.equal(ex.threadId, 'TB-2'); assert.equal(ex.ruleId, R.EXPLICIT_THREAD);
  assert.deepEqual(ex.evidence, [{ source: 'explicitThreadId', threadId: 'TB-2' }]);
  for (const bad of ['', '   ', 42, {}, false]) {
    const r = decide({ currentUserFact: { explicitThreadId: bad, genericContinuation: true }, eligibleOpenThreads: [thread('TB-1')] });
    assert.equal(r.action, 'none', 'malformed explicit pointer ' + JSON.stringify(bad) + ' must fail closed');
    assert.equal(r.ruleId, R.NONE_USER_POINTER_INVALID);
  }
  const archived = decide({ currentUserFact: { explicitThreadId: 'TB-ARCH' }, eligibleOpenThreads: [...two, thread('TB-ARCH', { archived: true })] });
  assert.equal(archived.action, 'none'); assert.equal(archived.ruleId, R.NONE_USER_POINTER_TARGET_INELIGIBLE);
  const missing = decide({ currentUserFact: { explicitThreadId: 'TB-404' }, eligibleOpenThreads: two });
  assert.equal(missing.action, 'none'); assert.equal(missing.ruleId, R.NONE_USER_POINTER_TARGET_INELIGIBLE);
  const withTokens = [thread('TB-1', { resumeToken: 'tok-one' }), thread('TB-2', { resumeToken: 'tok-two' })];
  const tok = decide({ currentUserFact: { resumeToken: 'tok-two' }, eligibleOpenThreads: withTokens });
  assert.equal(tok.action, 'bind'); assert.equal(tok.threadId, 'TB-2'); assert.equal(tok.ruleId, R.RESUME_TOKEN);
  const disagree = decide({ currentUserFact: { explicitThreadId: 'TB-1', resumeToken: 'tok-two' }, eligibleOpenThreads: withTokens });
  assert.equal(disagree.action, 'none'); assert.equal(disagree.ruleId, R.NONE_USER_POINTER_CONFLICT);
  const ambiguous = [thread('TB-1', { resumeTokens: ['shared-token'] }), thread('TB-2', { resumeTokens: ['shared-token'] })];
  const amb = decide({ currentUserFact: { resumeToken: 'shared-token' }, eligibleOpenThreads: ambiguous });
  assert.equal(amb.action, 'candidates'); assert.deepEqual(candidateIds(amb), ['TB-1', 'TB-2']);
  assert.equal(decide({ currentUserFact: { resumeToken: 'no-such-token' }, eligibleOpenThreads: withTokens }).action, 'none');
});

test('AC-P20 verified official resume is authoritative only when verified, legal and uncontradicted', () => {
  const two = [thread('TB-1'), thread('TB-2')];
  const resume = decide({ resumeFact: { verified: true, threadId: 'TB-2', workspaceKey: WS }, eligibleOpenThreads: two });
  assert.equal(resume.action, 'bind'); assert.equal(resume.threadId, 'TB-2'); assert.equal(resume.ruleId, R.VERIFIED_RESUME);
  assert.deepEqual(resume.evidence, [{ source: 'verifiedResume', threadId: 'TB-2' }]);
  for (const verified of [false, 'true', 1, undefined, null]) {
    const r = decide({ resumeFact: { verified, threadId: 'TB-2' }, eligibleOpenThreads: two });
    assert.equal(r.action, 'candidates'); assert.notEqual(r.ruleId, R.VERIFIED_RESUME); assert.equal('threadId' in r, false);
  }
  const archived = decide({ resumeFact: { verified: true, threadId: 'TB-ARCH' }, currentUserFact: { genericContinuation: true }, eligibleOpenThreads: [thread('TB-1'), thread('TB-ARCH', { archived: true })] });
  assert.equal(archived.action, 'none'); assert.equal(archived.ruleId, R.NONE_RESUME_TARGET_INELIGIBLE);
  const crossWs = decide({ resumeFact: { verified: true, threadId: 'TB-2', workspaceKey: 'D:' + BS + 'Other' }, eligibleOpenThreads: two });
  assert.equal(crossWs.action, 'none'); assert.equal(crossWs.ruleId, R.NONE_RESUME_INVALID);
  const agree = decide({ resumeFact: { verified: true, threadId: 'TB-2' }, currentUserFact: { explicitThreadId: 'TB-2', correction: true }, eligibleOpenThreads: two });
  assert.equal(agree.action, 'bind'); assert.equal(agree.threadId, 'TB-2'); assert.equal(agree.ruleId, R.VERIFIED_RESUME);
  const conflict = decide({ resumeFact: { verified: true, threadId: 'TB-1' }, currentUserFact: { explicitThreadId: 'TB-2' }, eligibleOpenThreads: two });
  assert.equal(conflict.action, 'none'); assert.equal(conflict.ruleId, R.CONFLICTING_AUTHORITIES); assert.equal('threadId' in conflict, false);
  for (const field of ['newGoal', 'newTask', 'negatesContinuation']) {
    for (const over of [{ resumeFact: { verified: true, threadId: 'TB-1' } }, { currentUserFact: { explicitThreadId: 'TB-1', [field]: true } }]) {
      const r = decide({ ...over, currentUserFact: { ...(over.currentUserFact || {}), [field]: true }, eligibleOpenThreads: [thread('TB-1')] });
      assert.equal(r.action, 'none', field + ' must veto an unbound automatic source'); assert.equal(r.ruleId, R.NONE_CONFLICT);
    }
  }
});

test('AC-P21 user correction: blocks inferred generic binding but not explicit pointer or verified official resume', () => {
  const two = [thread('TB-1'), thread('TB-2')];
  const genericCorrection = decide({ currentUserFact: { genericContinuation: true, correction: true }, eligibleOpenThreads: [thread('TB-1')] });
  assert.equal(genericCorrection.action, 'none'); assert.equal(genericCorrection.ruleId, R.NONE_CONFLICT);
  for (const correction of ['true', 1, {}]) {
    const malformed = decide({ currentUserFact: { correction }, eligibleOpenThreads: two });
    assert.notEqual(malformed.action, 'bind', 'non-boolean correction ' + JSON.stringify(correction) + ' must never bind');
  }
  const explicit = decide({ currentUserFact: { correction: true, explicitThreadId: 'TB-2' }, eligibleOpenThreads: two });
  assert.equal(explicit.action, 'bind'); assert.equal(explicit.threadId, 'TB-2'); assert.equal(explicit.ruleId, R.EXPLICIT_THREAD);
  const official = decide({ resumeFact: { verified: true, threadId: 'TB-2' }, currentUserFact: { correction: true }, eligibleOpenThreads: two });
  assert.equal(official.action, 'bind'); assert.equal(official.threadId, 'TB-2'); assert.equal(official.ruleId, R.VERIFIED_RESUME);
});

test('AC-P22 existing binding wins over new-goal noise/other open threads; invalid existing never falls through to guessing', () => {
  const existing = { active: true, threadId: 'TB-1', workspaceKey: WS_RAW, sessionId: SESSION };
  const two = [thread('TB-1'), thread('TB-2')];
  for (const fact of [{ genericContinuation: true }, { newTask: true }, { genericContinuation: true, correction: true }, { explicitThreadId: 'TB-2' }, {}]) {
    const r = decide({ existingBinding: existing, currentUserFact: fact, eligibleOpenThreads: two });
    assert.equal(r.action, 'existing', 'existing binding should remain first for ' + JSON.stringify(fact)); assert.equal(r.threadId, 'TB-1'); assert.equal(r.ruleId, R.EXISTING_ACTIVE);
    assert.deepEqual(r.evidence, [{ source: 'existingBinding', threadId: 'TB-1' }]);
  }
  const archivedTarget = decide({ existingBinding: existing, currentUserFact: { genericContinuation: true, explicitThreadId: 'TB-2' }, eligibleOpenThreads: [thread('TB-1', { archived: true }), thread('TB-2')] });
  assert.equal(archivedTarget.action, 'none'); assert.equal(archivedTarget.ruleId, R.NONE_EXISTING_TARGET_INELIGIBLE); assert.equal('threadId' in archivedTarget, false);
  const stale = { ...existing, sessionId: 'accept-session-B' };
  const notInherited = decide({ existingBinding: stale, currentUserFact: { genericContinuation: true }, eligibleOpenThreads: two });
  assert.equal(notInherited.action, 'candidates', 'binding for another session must not be inherited');
  const otherWorkspace = { ...existing, workspaceKey: 'D:' + BS + 'Other' };
  assert.equal(decide({ existingBinding: otherWorkspace, currentUserFact: { genericContinuation: true }, eligibleOpenThreads: two }).action, 'candidates');
  const inactive = { ...existing, active: false };
  assert.equal(decide({ existingBinding: inactive, currentUserFact: { genericContinuation: true }, eligibleOpenThreads: two }).action, 'candidates');
  const contradictory = { ...existing, active: false, status: 'active' };
  assert.equal(decide({ existingBinding: contradictory, currentUserFact: { genericContinuation: true }, eligibleOpenThreads: two }).action, 'none', 'contradictory active flags fail closed');
});

test('AC-P23 explicit selection is exact, canonicalized, non-duplicated and only from the presented candidate set', () => {
  const ok = validateExplicitSelection({ candidateThreadIds: ['TB-1', 'TB-2'], selectedThreadId: ' TB-2 ', workspaceKey: WS_RAW, sessionId: SESSION });
  assert.deepEqual(ok, { ok: true, threadId: 'TB-2', workspaceKey: WS, sessionId: SESSION });
  const cases = [
    [null, BIND_SELECTION_REASONS.INVALID_ARGUMENTS],
    [{ candidateThreadIds: ['TB-1'], selectedThreadId: 'TB-1', workspaceKey: '', sessionId: SESSION }, BIND_SELECTION_REASONS.INVALID_WORKSPACE],
    [{ candidateThreadIds: ['TB-1'], selectedThreadId: 'TB-1', workspaceKey: WS, sessionId: '' }, BIND_SELECTION_REASONS.INVALID_SESSION],
    [{ candidateThreadIds: 'TB-1', selectedThreadId: 'TB-1', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST],
    [{ candidateThreadIds: [], selectedThreadId: 'TB-1', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.EMPTY_CANDIDATE_LIST],
    [{ candidateThreadIds: ['TB-1', ''], selectedThreadId: 'TB-1', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST],
    [{ candidateThreadIds: ['TB-1', 2], selectedThreadId: 'TB-1', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST],
    [{ candidateThreadIds: ['TB-1', 'TB-1'], selectedThreadId: 'TB-1', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.DUPLICATE_CANDIDATE],
    [{ candidateThreadIds: ['TB-1'], selectedThreadId: '', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.INVALID_SELECTED],
    [{ candidateThreadIds: ['TB-1'], selectedThreadId: 2, workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.INVALID_SELECTED],
    [{ candidateThreadIds: ['TB-1'], selectedThreadId: 'TB-3', workspaceKey: WS, sessionId: SESSION }, BIND_SELECTION_REASONS.NOT_A_CANDIDATE],
  ];
  for (const [input, reason] of cases) assert.deepEqual(validateExplicitSelection(input), { ok: false, reason }, JSON.stringify(input));
});
