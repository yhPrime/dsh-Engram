// M7.2a3 RuleInjectionLedger: two-phase commit, metadata-only LRU records, budgets and snapshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RuleInjectionLedger, RULE_INJECTION_LEDGER_DEFAULTS } from '../src/index.js';
import { renderRuleRecallBlock } from 'engram-contracts';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const NOW = 123456789;
function pendingEntry(ruleId = 'r1', revision = 1, contentDigest = DIGEST_A, extra = {}) {
  return {
    ruleId, revision, contentDigest, materialKind: 'rule', action: 'first-inject',
    firstPosition: 'topic-hit', lastPosition: 'topic-hit', position: 'topic-hit',
    injectedEpoch: null, epoch: 'e0', turnId: 't1', messageId: 'planned-' + ruleId,
    lastCheckedAt: NOW, lastDecision: 'pending', lastCheckKey: 'k-t1', ...extra,
  };
}
function visibleMessage(ruleId = 'r1', revision = 1, contentDigest = DIGEST_A, id = 'actual-1', seq = 9) {
  const content = renderRuleRecallBlock({ ruleId, revision, contentDigest, title: 'Rule', text: 'Body', position: 'topic-hit' });
  return { id, seq, role: 'user', source: { kind: 'engram-rule-recall' }, content: [{ type: 'text', text: content }] };
}
function seedCommit(ledger, sessionId, ruleId, revision = 1, digest = DIGEST_A, turnId = 't1') {
  ledger.addPending(sessionId, pendingEntry(ruleId, revision, digest));
  return ledger.reconcileVisible(sessionId, [visibleMessage(ruleId, revision, digest, 'actual-' + ruleId, 1)], { turnId, contextEpoch: 'e0', at: NOW });
}

test('ledger-01 pending is not injected until the current visible surface actually contains its witness', () => {
  const ledger = new RuleInjectionLedger();
  ledger.addPending('s1', pendingEntry());
  assert.equal(ledger.snapshot('s1').committed.length, 0);
  assert.equal(ledger.snapshot('s1').pending.length, 1);
  assert.equal(ledger.isCommitted('s1', 'r1', 1, DIGEST_A), false);
  const expired = ledger.reconcileVisible('s1', [], { turnId: 't2', contextEpoch: 'e0', at: NOW });
  assert.equal(expired.droppedPending.length, 1);
  assert.equal(ledger.getPending('s1').length, 0);
  assert.equal(ledger.getCommitted('s1').length, 0);
  ledger.addPending('s1', pendingEntry('r1', 1, DIGEST_A, { turnId: 't2' }));
  const committed = ledger.reconcileVisible('s1', [visibleMessage()], { turnId: 't2', contextEpoch: 'e0', at: NOW });
  assert.equal(committed.committed.length, 1);
  assert.equal(ledger.isCommitted('s1', 'r1', 1, DIGEST_A), true);
  assert.equal(ledger.getPending('s1').length, 0);
});

test('ledger-02 committed record retains actual messageId, seq, epoch and positions', () => {
  const ledger = new RuleInjectionLedger();
  ledger.addPending('s1', pendingEntry('r1', 3, DIGEST_A, { firstPosition: 'task-before', lastPosition: 'topic-hit', position: 'topic-hit' }));
  ledger.reconcileVisible('s1', [visibleMessage('r1', 3, DIGEST_A, 'real-message-id', 42)], { turnId: 't2', contextEpoch: 'dsh-compaction-v1:2', at: NOW });
  const record = ledger.getCommitted('s1')[0];
  assert.equal(record.ruleId, 'r1');
  assert.equal(record.revision, 3);
  assert.equal(record.contentDigest, DIGEST_A);
  assert.equal(record.injectedMessageId, 'real-message-id');
  assert.equal(record.injectedSeq, 42);
  assert.equal(record.injectedEpoch, 'dsh-compaction-v1:2');
  assert.equal(record.firstPosition, 'task-before');
  assert.equal(record.lastPosition, 'topic-hit');
  assert.equal(record.position, 'topic-hit');
  assert.equal(record.committed, true);
  assert.equal(record.lastCheckedAt, NOW);
});

test('ledger-03 duplicate pending keys update in place and committing the same target never duplicates committed entries', () => {
  const ledger = new RuleInjectionLedger();
  ledger.addPending('s1', pendingEntry('r1', 1, DIGEST_A, { messageId: 'planned-old' }));
  ledger.addPending('s1', pendingEntry('r1', 1, DIGEST_A, { messageId: 'planned-new' }));
  assert.equal(ledger.getPending('s1').length, 1);
  assert.equal(ledger.getPending('s1')[0].messageId, 'planned-new');
  ledger.reconcileVisible('s1', [visibleMessage()], { turnId: 't2', contextEpoch: 'e0', at: NOW });
  assert.equal(ledger.getCommitted('s1').length, 1);
  assert.equal(ledger.getCommitted('s1')[0].injectedMessageId, 'actual-1');
  assert.equal(ledger.commit('s1', 'r1', { messageId: 'extra' }), null, 'no pending means no second commit');
  ledger.addPending('s1', pendingEntry('r1', 1, DIGEST_A, { messageId: 'planned-again' }));
  assert.equal(ledger.getCommitted('s1').length, 1, 'the old committed target remains while reinjection is pending');
  assert.equal(ledger.getPending('s1').length, 1);
  ledger.reconcileVisible('s1', [visibleMessage()], { turnId: 't3', contextEpoch: 'e0', at: NOW + 1 });
  assert.equal(ledger.getCommitted('s1').length, 1);
  assert.equal(ledger.getCommitted('s1')[0].injectedMessageId, 'actual-1');
});

test('ledger-04 a missing or mismatched witness never commits a pending entry', () => {
  const ledger = new RuleInjectionLedger();
  ledger.addPending('s1', pendingEntry('r1', 1, DIGEST_A));
  const wrongDigest = visibleMessage('r1', 1, DIGEST_B);
  const first = ledger.reconcileVisible('s1', [wrongDigest], { turnId: 't1', contextEpoch: 'e0', at: NOW });
  assert.equal(first.committed.length, 0);
  assert.equal(ledger.getCommitted('s1').length, 0);
  const forged = { ...visibleMessage('r1', 1, DIGEST_A), source: { kind: 'user' } };
  const second = ledger.reconcileVisible('s1', [forged], { turnId: 't2', contextEpoch: 'e0', at: NOW });
  assert.equal(second.committed.length, 0);
  assert.equal(second.droppedPending.length, 1);
  assert.equal(ledger.getPending('s1').length, 0);
  assert.equal(ledger.getCommitted('s1').length, 0);
});

test('ledger-05 digest or revision changes replace only through a matching visible commit', () => {
  const ledger = new RuleInjectionLedger();
  ledger.addPending('s1', pendingEntry('r1', 1, DIGEST_A));
  const oldMessage = visibleMessage('r1', 1, DIGEST_A, 'old', 1);
  ledger.reconcileVisible('s1', [oldMessage], { turnId: 't2', contextEpoch: 'e0', at: NOW });
  assert.equal(ledger.getCommitted('s1')[0].revision, 1);
  ledger.addPending('s1', pendingEntry('r1', 2, DIGEST_B, { messageId: 'planned-r2', turnId: 't3' }));
  const notYet = ledger.reconcileVisible('s1', [oldMessage], { turnId: 't3', contextEpoch: 'e0', at: NOW });
  assert.equal(notYet.committed.length, 0);
  assert.equal(ledger.getCommitted('s1')[0].revision, 1, 'old committed metadata survives an unconfirmed reinjection');
  assert.equal(ledger.getCommitted('s1')[0].contentDigest, DIGEST_A);
  const changed = ledger.reconcileVisible('s1', [visibleMessage('r1', 2, DIGEST_B, 'new', 2)], { turnId: 't4', contextEpoch: 'e0', at: NOW });
  assert.equal(changed.committed.length, 1);
  assert.equal(ledger.getCommitted('s1')[0].revision, 2);
  assert.equal(ledger.getCommitted('s1')[0].contentDigest, DIGEST_B);
  assert.equal(ledger.getCommitted('s1').length, 1);
});

test('ledger-06 LRU caps govern sessions, committed/pending entries, evaluations, turns and audit', () => {
  const ledger = new RuleInjectionLedger({ maxSessions: 2, maxEntriesPerSession: 2, maxPendingPerSession: 1, maxAudit: 2, maxEvaluatedPerSession: 1, maxTurnsPerSession: 1 });
  ledger.addPending('s1', pendingEntry('r1'));
  ledger.addPending('s2', pendingEntry('r1'));
  ledger.auditEvent('s1', { reason: 'keep-s1-hot' });
  ledger.addPending('s3', pendingEntry('r1'));
  assert.equal(ledger.snapshot('s2').pending.length, 0, 'least recently touched session was evicted');
  assert.equal(ledger.snapshot('s1').pending.length, 1);
  assert.equal(ledger.snapshot('s3').pending.length, 1);
  ledger.addPending('s3', pendingEntry('r2'));
  assert.deepEqual(ledger.snapshot('s3').pending.map((entry) => entry.ruleId), ['r2']);
  ledger.addPending('s3', pendingEntry('r3'));
  assert.deepEqual(ledger.snapshot('s3').pending.map((entry) => entry.ruleId), ['r3']);
  ledger.auditEvent('s3', { reason: 'one' });
  ledger.auditEvent('s3', { reason: 'two' });
  ledger.auditEvent('s3', { reason: 'three' });
  const audit = ledger.snapshot('s3').audit;
  assert.equal(audit.length, 2);
  assert.deepEqual(audit.map((event) => event.reason), ['two', 'three']);
  assert.equal(audit[1].seq > audit[0].seq, true);
  ledger.markEvaluated('s3', 'key1', 't1');
  ledger.markEvaluated('s3', 'key2', 't1');
  assert.equal(ledger.wasEvaluated('s3', 'key1', 't1'), false);
  assert.equal(ledger.wasEvaluated('s3', 'key2', 't1'), true);
  ledger.charge('s3', 't1', 'e0', 5);
  ledger.charge('s3', 't2', 'e0', 7);
  assert.deepEqual({ ...ledger.budgetCounts('s3', { turnId: 't1', contextEpoch: 'e0' }) }, { turnTokens: 0, epochTokens: 12 });
  assert.deepEqual({ ...ledger.budgetCounts('s3', { turnId: 't2', contextEpoch: 'e0' }) }, { turnTokens: 7, epochTokens: 12 });
  const committedLedger = new RuleInjectionLedger({ maxEntriesPerSession: 2 });
  seedCommit(committedLedger, 'c', 'r1');
  seedCommit(committedLedger, 'c', 'r2');
  seedCommit(committedLedger, 'c', 'r3');
  assert.deepEqual(committedLedger.getCommitted('c').map((entry) => entry.ruleId), ['r2', 'r3']);
  assert.equal(RULE_INJECTION_LEDGER_DEFAULTS.maxEntriesPerSession, 512);
  assert.equal(RULE_INJECTION_LEDGER_DEFAULTS.maxAudit, 256);
});

test('ledger-07 token counters charge per turn and per epoch and invalid token counts fail closed', () => {
  const ledger = new RuleInjectionLedger();
  assert.deepEqual({ ...ledger.charge('s', 't1', 'e0', 100) }, { turnTokens: 100, epochTokens: 100 });
  assert.deepEqual({ ...ledger.charge('s', 't1', 'e0', 50) }, { turnTokens: 150, epochTokens: 150 });
  assert.deepEqual({ ...ledger.charge('s', 't2', 'e0', 25) }, { turnTokens: 25, epochTokens: 175 });
  assert.deepEqual({ ...ledger.budgetCounts('s', { turnId: 't1', contextEpoch: 'e0' }) }, { turnTokens: 150, epochTokens: 175 });
  assert.deepEqual({ ...ledger.charge('s', 't3', 'e1', 10) }, { turnTokens: 10, epochTokens: 10 });
  assert.deepEqual({ ...ledger.budgetCounts('s', { turnId: 't1', contextEpoch: 'e1' }) }, { turnTokens: 150, epochTokens: 10 });
  assert.deepEqual({ ...ledger.budgetCounts('s', { turnId: 't1', contextEpoch: 'e0' }) }, { turnTokens: 150, epochTokens: 0 }, 'an old epoch counter is no longer charged');
  assert.deepEqual({ ...ledger.budgetCounts('s', { turnId: 't3', contextEpoch: 'e1' }) }, { turnTokens: 10, epochTokens: 10 });
  assert.throws(() => ledger.charge('s', 't1', 'e1', -1), TypeError);
  assert.throws(() => ledger.charge('s', 't1', 'e1', 1.5), TypeError);
  assert.deepEqual({ ...ledger.budgetCounts('missing-session', { turnId: 't1', contextEpoch: 'e1' }) }, { turnTokens: 0, epochTokens: 0 });
});

test('ledger-08 snapshots are frozen copies without bodies or session data and clear/reset are isolated', () => {
  const ledger = new RuleInjectionLedger({ maxAudit: 4 });
  const secret = 'TOP SECRET RULE BODY';
  ledger.addPending('secret-session', pendingEntry('r1', 1, DIGEST_A, {
    text: secret, title: secret, content: secret, sessionId: 'secret-session', token: 'secret-ref-token',
    ruleWitness: { text: secret },
  }));
  ledger.auditEvent('secret-session', { reason: 'position-hit', ruleId: 'r1', revision: 1, tokens: 3, degraded: false, action: 'first-inject' });
  const snap = ledger.snapshot('secret-session');
  const serialized = JSON.stringify(snap);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('secret-session'), false);
  assert.equal(serialized.includes('secret-ref-token'), false);
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.pending), true);
  assert.equal(Object.isFrozen(snap.pending[0]), true);
  assert.equal(Object.isFrozen(snap.audit), true);
  assert.throws(() => { snap.pending[0].ruleId = 'hacked'; }, TypeError);
  assert.equal(ledger.getPending('secret-session')[0].ruleId, 'r1');
  const copy = ledger.getPending('secret-session')[0];
  try { copy.ruleId = 'changed-copy'; } catch {}
  assert.equal(ledger.getPending('secret-session')[0].ruleId, 'r1');
  assert.equal(ledger.snapshot('secret-session', { limit: 0 }).audit.length, 0);
  ledger.addPending('other-session', pendingEntry('r2'));
  assert.equal(ledger.clear('secret-session'), true);
  assert.equal(ledger.snapshot('secret-session').pending.length, 0);
  assert.equal(ledger.snapshot('other-session').pending.length, 1);
  ledger.reset();
  assert.equal(ledger.snapshot('other-session').pending.length, 0);
  ledger.auditEvent('a', { reason: 'x' });
  ledger.clear();
  assert.equal(ledger.snapshot('a').audit.length, 0);
});
