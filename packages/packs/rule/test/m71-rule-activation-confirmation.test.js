// M7.1 A3: user confirmation is the only route into active; gate v2 only recommends draft.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ruleConfirmationDigest, ruleActivationFingerprint, readRuleActivationConfirmation,
  RULE_CONFIRMATION_KIND, RULE_CONFIRMATION_VERSION, RULE_CONFIRMATION_ACTION,
} from 'engram-contracts';
import {
  RulePackError, RULE_GATE_POLICY_VERSION, RULE_TYPE_ID, RULE_SCHEMA_VERSION, RULE_TYPE_DEFINITION,
} from '../src/index.js';
import { bootRule } from './helpers.js';
import { S1_REVIEW_ORACLE_FIXTURES } from './s1-review-oracle-fixtures.js';
import { S1_REVIEW_FIX3_FIXTURES } from './s1-review-fix3-fixtures.js';

const DATA = { title: '回答格式', text: '用户明确要求：所有回答先给结论。', recall: { positions: ['session-assembly'], text: '所有回答的格式与结论顺序' } };
const ruleError = (code) => (error) => error instanceof RulePackError && error.code === code;
const digestOf = (node) => ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
const candidate = (overrides = {}) => ({ kind: 'rule', operation: 'remember', data: DATA, ...overrides });
const tableCounts = (b) => Object.fromEntries(['gam_nodes', 'gam_node_revisions', 'write_commands', 'governance_reviews']
  .map((table) => [table, b.store.get('SELECT COUNT(*) AS n FROM ' + table).n]));

test('M7.1-01 assessGate rule-gate-v2 returns only draft/dormant/reject, preserves reasons and writes nothing', async (t) => {
  const b = await bootRule(t);
  assert.equal(RULE_GATE_POLICY_VERSION, 'rule-gate-v2');
  assert.deepEqual(b.pack.assessGate(candidate()), { decision: 'draft', reasons: ['explicit-claim-rule'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate(candidate({ data: { ...DATA, conditional: true } })), { decision: 'dormant', reasons: ['conditional-review'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate(candidate({ data: { title: '猜测', text: '天气很好。' } })), { decision: 'dormant', reasons: ['weak-user-attribution'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate(candidate({ operation: 'correct', canonicalKey: 'rule:format:answer' })), { decision: 'draft', reasons: ['explicit-correct-tool'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate(candidate({ operation: 'correct', canonicalKey: 'auto:' + 'a'.repeat(64) })), { decision: 'dormant', reasons: ['missing-explicit-canonical-key'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate(candidate({ operation: 'forget' })), { decision: 'draft', reasons: ['explicit-forget-tool'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate(candidate({ data: { title: '缺少正文' } })), { decision: 'reject', reasons: ['invalid-data'], policyVersion: 'rule-gate-v2' });
  const before = tableCounts(b);
  for (const fixture of [...S1_REVIEW_ORACLE_FIXTURES, ...S1_REVIEW_FIX3_FIXTURES]) {
    const verdict = b.pack.assessGate(candidate({ data: { title: 'fixture ' + fixture.id, text: fixture.text } }));
    assert.notEqual(verdict.decision, 'active', fixture.id);
    assert.equal(verdict.policyVersion, 'rule-gate-v2');
  }
  assert.deepEqual(tableCounts(b), before);
  assert.equal(b.pack.list().length, 0);
});

test('M7.1-02 missing, blank or malformed confirmationDigest is rejected with required/invalid and zero writes', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const before = tableCounts(b);
  for (const supplied of [undefined, null, '', '   ', 7, true, {}, []]) {
    assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: supplied }), ruleError('RULE_CONFIRMATION_REQUIRED'), String(supplied));
  }
  for (const supplied of ['a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), ' ' + 'a'.repeat(64), 'a'.repeat(64) + ' ']) {
    assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: supplied }), ruleError('RULE_CONFIRMATION_INVALID'), supplied);
  }
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.equal(b.pack.get(draft.id).revision, 1);
  assert.deepEqual(tableCounts(b), before);
});

test('M7.1-03 stale expectedRevision or stale digest after a real draft revise is rejected without writing', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const oldDigest = digestOf(draft);
  const revised = b.gate.submit({
    kind: 'node.revise', nodeId: draft.id, expectedRevision: 1, actor: 'test', reason: 'draft revise',
    data: { ...DATA, text: '用户明确要求：所有回答先给引用。' },
  });
  assert.equal(revised.state, 'draft');
  assert.equal(revised.revision, 2);
  assert.notEqual(digestOf(revised), oldDigest);
  const before = tableCounts(b);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: oldDigest }),
    (error) => ruleError('RULE_CONFIRMATION_STALE')(error) && error.details.reason === 'revision');
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 2, reviewer: 'alice', confirmationDigest: oldDigest }),
    (error) => ruleError('RULE_CONFIRMATION_STALE')(error) && error.details.reason === 'digest');
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.equal(b.pack.get(draft.id).revision, 2);
  assert.deepEqual(tableCounts(b), before);
});

test('M7.1-04 valid confirmation writes exactly one versioned approve evidence row and transitions with data unchanged', async (t) => {
  const b = await bootRule(t);
  const data = { text: '每次磁盘清理完成后，必须复扫并与清理前账本对账。', title: '清理对账', scope: 'disk-cleanup', environment: 'production', conditional: false, validFrom: '2026-01-01T00:00:00Z', validUntil: '2027-01-01T00:00:00Z', recall: { positions: ['task-before'], text: '每次磁盘清理完成后的复扫与对账' } };
  const draft = b.pack.capture(data);
  const digest = digestOf(draft);
  const active = b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', note: 'I read this exact text', confirmationDigest: digest, actor: 'ui:inbox', reason: 'ui:rule.activate' });
  assert.equal(active.state, 'active');
  assert.equal(active.revision, 2);
  assert.equal(active.typeId, RULE_TYPE_ID);
  assert.equal(active.schemaVersion, RULE_SCHEMA_VERSION);
  assert.deepEqual(active.data, data);
  assert.equal(Object.hasOwn(active.data, 'confirmationDigest'), false);
  const reviews = b.governance.listReviews({ nodeId: draft.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].decision, 'approve');
  assert.equal(reviews[0].reviewer, 'alice');
  assert.match(reviews[0].createdAt, /^\d{4}-\d{2}-\d{2}T/u);
  const parsed = readRuleActivationConfirmation(reviews[0].note);
  assert.deepEqual(parsed, {
    kind: RULE_CONFIRMATION_KIND, version: RULE_CONFIRMATION_VERSION, action: RULE_CONFIRMATION_ACTION,
    draftRevision: 1, confirmationDigest: digest, policyVersion: 'rule-gate-v2',
    requestFingerprint: ruleActivationFingerprint({ nodeId: draft.id, expectedRevision: 1, confirmationDigest: digest, reviewer: 'alice', note: 'I read this exact text', actor: 'ui:inbox', reason: 'ui:rule.activate' }),
    confirmedVia: 'ui:inbox', userNote: 'I read this exact text',
  });
  assert.deepEqual(b.graph.listRevisions(draft.id).map((entry) => entry.state), ['draft', 'active']);
  assert.equal(b.gate.listCommands().filter((entry) => entry.kind === 'node.transition' && entry.commandId.startsWith('rule-activate:')).length, 1);
});

test('M7.1-05 identical retry returns the active node without another review/revision; retired never resurrects', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const input = { nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(draft), actor: 'ui:inbox' };
  const first = b.pack.activate(input);
  const afterFirst = tableCounts(b);
  const second = b.pack.activate({ ...input, note: null, reason: null });
  assert.equal(second.state, 'active');
  assert.equal(second.revision, first.revision);
  assert.equal(second.id, first.id);
  assert.deepEqual(tableCounts(b), afterFirst, 'same normalized request retry writes nothing');
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1);
  const retired = b.pack.retire({ nodeId: draft.id, expectedRevision: first.revision, reason: 'obsolete' });
  assert.equal(retired.state, 'retired');
  const afterRetire = tableCounts(b);
  assert.throws(() => b.pack.activate(input), (error) => ruleError('RULE_STATE_INVALID')(error));
  assert.equal(b.pack.get(draft.id).state, 'retired');
  assert.deepEqual(tableCounts(b), afterRetire, 'a retired rule cannot be resurrected by its old confirmation');
});

test('M7.1-06 same revision/digest with another reviewer, note, actor or reason is a conflict and never a retry', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const input = { nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', note: 'reviewed', confirmationDigest: digestOf(draft), actor: 'ui:inbox', reason: 'ui:rule.activate' };
  const active = b.pack.activate(input);
  const before = tableCounts(b);
  for (const change of [{ reviewer: 'bob' }, { note: 'other note' }, { actor: 'other-channel' }, { reason: 'other reason' }]) {
    assert.throws(() => b.pack.activate({ ...input, ...change }), ruleError('RULE_CONFIRMATION_CONFLICT'), JSON.stringify(change));
    assert.equal(b.pack.get(draft.id).state, 'active');
    assert.equal(b.pack.get(draft.id).revision, active.revision);
    assert.deepEqual(tableCounts(b), before);
  }
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1);
});

test('M7.1-07 feature switch off and missing/blank reviewer reject before any write; digest check precedes review', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const digest = digestOf(draft);
  const before = tableCounts(b);
  b.switches.setEnabled('rule.review', false);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest }), ruleError('RULE_FEATURE_DISABLED'));
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice' }), ruleError('RULE_FEATURE_DISABLED'));
  assert.deepEqual(tableCounts(b), before);
  b.switches.setEnabled('rule.review', true);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: '   ', confirmationDigest: digest }), ruleError('RULE_REVIEW_REQUIRED'));
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, confirmationDigest: digest }), ruleError('RULE_REVIEW_REQUIRED'));
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice' }), ruleError('RULE_CONFIRMATION_REQUIRED'));
  assert.deepEqual(tableCounts(b), before);
  assert.equal(b.pack.get(draft.id).state, 'draft');
});

test('M7.1-08 content changed under a forged same revision is rejected by the server re-computed digest', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const reviewedDigest = digestOf(draft);
  const changed = { ...draft.data, text: '用户明确要求：所有回答先给攻击者改过的文本。' };
  b.store.run('UPDATE gam_node_revisions SET data_json = ? WHERE node_id = ? AND revision = 1', JSON.stringify(changed), draft.id);
  assert.deepEqual(b.pack.get(draft.id).data, changed);
  assert.equal(b.pack.get(draft.id).revision, 1);
  const before = tableCounts(b);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: reviewedDigest }),
    (error) => ruleError('RULE_CONFIRMATION_STALE')(error) && error.details.reason === 'digest');
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.deepEqual(tableCounts(b), before);
});

test('M7.1-09 reviewId and commandId are deterministic for the request, and an existing conflicting id is never overwritten', async (t) => {
  const b = await bootRule(t);
  const bad = b.pack.capture(DATA);
  const badDigest = digestOf(bad);
  const badIdentity = createHash('sha256').update(JSON.stringify([bad.id, 1, badDigest]), 'utf8').digest('hex');
  const foreignId = 'rule-confirm:' + badIdentity;
  b.governance.recordReview({ id: foreignId, nodeId: bad.id, decision: 'approve', reviewer: 'mallory', note: '{"kind":"foreign-approve"}' });
  const before = tableCounts(b);
  assert.throws(() => b.pack.activate({ nodeId: bad.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: badDigest }), ruleError('RULE_CONFIRMATION_CONFLICT'));
  const badReviews = b.governance.listReviews({ nodeId: bad.id });
  assert.equal(badReviews.length, 1);
  assert.equal(badReviews[0].id, foreignId);
  assert.equal(badReviews[0].reviewer, 'mallory');
  assert.equal(badReviews[0].note, '{"kind":"foreign-approve"}');
  assert.equal(b.pack.get(bad.id).state, 'draft');
  assert.deepEqual(tableCounts(b), before);

  const good = b.pack.capture({ ...DATA, allowDuplicateDraft: true });
  const digest = digestOf(good);
  const identity = createHash('sha256').update(JSON.stringify([good.id, 1, digest]), 'utf8').digest('hex');
  const active = b.pack.activate({ nodeId: good.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest, actor: 'ui:inbox' });
  assert.equal(active.state, 'active');
  const review = b.governance.listReviews({ nodeId: good.id })[0];
  assert.equal(review.id, 'rule-confirm:' + identity);
  const command = b.gate.listCommands().find((entry) => entry.commandId === 'rule-activate:' + identity);
  assert.ok(command);
  assert.equal(command.kind, 'node.transition');
  assert.equal(command.actor, 'ui:inbox');
});

test('M7.1-10 a transition failure after recordReview rolls the confirmation back; a later retry leaves exactly one review', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture(DATA);
  const input = { nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(draft) };
  const before = tableCounts(b);
  const originalSubmit = b.gate.submit;
  b.gate.submit = function submit(command) {
    if (command.kind === 'node.transition') throw new Error('injected transition failure');
    return originalSubmit.call(b.gate, command);
  };
  try {
    assert.throws(() => b.pack.activate(input), /injected transition failure/u);
  } finally {
    b.gate.submit = originalSubmit;
  }
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.equal(b.pack.get(draft.id).revision, 1);
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 0);
  assert.deepEqual(tableCounts(b), before);
  const active = b.pack.activate(input);
  assert.equal(active.state, 'active');
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1);
  assert.equal(b.graph.listRevisions(draft.id).length, 2);
});

test('M7.1-11 four-state table/schema stay exact; two drafts can be confirmed, retire keeps old semantics, superseded/retired are terminal', async (t) => {
  const b = await bootRule(t);
  assert.equal(RULE_SCHEMA_VERSION, 2);
  assert.deepEqual([...RULE_TYPE_DEFINITION.states], ['draft', 'active', 'superseded', 'retired']);
  assert.deepEqual(RULE_TYPE_DEFINITION.transitions, { draft: ['active', 'retired'], active: ['superseded', 'retired'] });
  assert.equal(RULE_TYPE_DEFINITION.transitions.superseded, undefined);
  assert.equal(RULE_TYPE_DEFINITION.transitions.retired, undefined);
  assert.deepEqual(Object.keys(RULE_TYPE_DEFINITION.schema.properties).sort(), ['conditional', 'environment', 'proposedRecall', 'recall', 'scope', 'text', 'title', 'validFrom', 'validUntil'].sort());
  const a = b.pack.capture(DATA);
  const c = b.pack.capture({ title: '另一条', text: '用户明确要求：另一条规则先给风险。', recall: { positions: ['topic-hit'], text: '另一条规则的召回条件' } });
  const aInput = { nodeId: a.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(a) };
  const cInput = { nodeId: c.id, expectedRevision: 1, reviewer: 'carol', confirmationDigest: digestOf(c) };
  const activeA = b.pack.activate(aInput);
  const activeC = b.pack.activate(cInput);
  assert.equal(activeA.state, 'active');
  assert.equal(activeC.state, 'active');
  assert.deepEqual(b.pack.list({ state: 'active' }).map((n) => n.id).sort(), [a.id, c.id].sort(), 'confirmation never auto-supersedes another active rule');
  const retiredA = b.pack.retire({ nodeId: a.id, expectedRevision: activeA.revision });
  assert.equal(retiredA.state, 'retired');
  assert.throws(() => b.pack.activate(aInput), ruleError('RULE_STATE_INVALID'));
  const supersededC = b.gate.submit({ kind: 'node.transition', nodeId: c.id, expectedRevision: activeC.revision, toState: 'superseded', actor: 'test', reason: 'user decision' });
  assert.equal(supersededC.state, 'superseded');
  assert.throws(() => b.pack.activate(cInput), ruleError('RULE_STATE_INVALID'));
  assert.throws(() => b.pack.retire({ nodeId: c.id, expectedRevision: supersededC.revision }), ruleError('RULE_STATE_INVALID'));
  assert.equal(b.pack.get(a.id).state, 'retired');
  assert.equal(b.pack.get(c.id).state, 'superseded');
  const d = b.pack.capture(DATA);
  assert.throws(() => b.pack.retire({ nodeId: d.id, expectedRevision: 1, confirmationDigest: digestOf(d) }), ruleError('RULE_INVALID'));
  assert.equal(b.pack.retire({ nodeId: d.id, expectedRevision: 1 }).state, 'retired');
});
