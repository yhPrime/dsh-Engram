// M7.2a3 unified rule recall runtime: eligibility, T3 injection, re-injection, budgets and audit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DisclosureGate, RULE_RECALL_DEFAULTS, RULE_RECALL_REASONS, ruleRecallEligible } from '../src/index.js';
import { RuleInjectionLedger } from '../src/rule-injection-ledger.js';
import { ruleConfirmationDigest } from 'engram-contracts';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
function ruleNode(id, dataOver = {}, attrs = {}) {
  const base = { title: 'Rule ' + id, text: 'FULL BODY ' + id + ' 用户要求：回答先给结论。', recall: { positions: ['topic-hit'], text: 'alpha trigger ' + id } };
  const data = { ...base, ...dataOver };
  if (dataOver.recall) data.recall = dataOver.recall;
  return { id, typeId: 'rule.directive', schemaVersion: 2, state: 'active', revision: 1, ...attrs, data };
}
function digestOf(node) { return ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data }); }
function harness(t, { nodes = [], switches = {}, gateOptions = {}, ruleRecall = undefined } = {}) {
  const map = new Map(nodes.map((node) => [node.id, node]));
  const behavior = { semantic: 'ok', step: 'ok' };
  const candidates = () => [...map.values()].map((node) => ({ nodeId: node.id, score: 1 }));
  const index = {
    search() { return { status: 'ok', results: [] }; },
    searchLexical() { return candidates(); },
    searchSemantic() {
      if (behavior.semantic === 'paused') return { status: 'paused', code: 'EMBEDDING_PROVIDER_DISABLED', reason: 'provider stopped' };
      if (behavior.semantic === 'throw') throw Object.assign(new Error('provider down'), { code: 'EMBEDDING_PROVIDER_ERROR' });
      return { status: 'ok', candidates: candidates() };
    },
    semanticStep({ compute }) {
      if (behavior.step === 'paused') return { status: 'paused', code: 'INDEX_FEATURE_DISABLED', reason: 'index paused' };
      if (behavior.step === 'throw') throw Object.assign(new Error('semantic step down'), { code: 'SEMANTIC_STEP_UNAVAILABLE' });
      return { status: 'ok', result: compute({ latestUserIntent: 'alpha trigger' }) };
    },
  };
  const gate = new DisclosureGate({
    switches: { isEnabled: (id) => switches[id] !== false },
    graph: { getNode: (id) => map.get(id) ?? null, listNodes: () => [...map.values()] },
    index, governance: { recordFeedback() {} }, contentFs: { dataRoot: 'unused-a3-test' },
    now: () => NOW, secret: 'a3-runtime-test-secret', ...gateOptions,
    ...(ruleRecall === undefined ? {} : { ruleRecall }),
  });
  return { gate, map, behavior, index };
}
const auditAt = (turn = 't1', epoch = 'dsh-compaction-v1:0', sessionId = 'session-A') => ({ sessionId, turnId: turn, contextEpoch: epoch });
const request = (extra = {}) => ({ position: 'topic-hit', snapshot: { latestUserIntent: 'alpha trigger' }, visible: { status: 'available', messages: [] }, ...extra });
function hostMessage(ruleMessage, id = 'host-msg-1', seq = 1) {
  return { id, seq, role: 'user', content: [{ type: 'text', text: ruleMessage.content }], source: { ...ruleMessage.source } };
}
function hasReason(result, reason) { return result.audit.some((entry) => entry.reason === reason); }

test('a3-runtime-01 eligibility covers four positions, multi-position union, this-session cross-session, missing recall and proposed only', () => {
  const session = { sessionId: 'session-A' };
  for (const position of ['session-assembly', 'task-before', 'topic-hit', 'this-session']) {
    const data = { recall: { positions: [position], text: 'trigger', ...(position === 'this-session' ? { sessionId: 'session-A' } : {}) } };
    const node = ruleNode('r-' + position, data);
    assert.equal(ruleRecallEligible(node, { position }, session, NOW).eligible, true, position);
    const cross = ruleRecallEligible(node, { position }, { sessionId: 'session-B' }, NOW);
    if (position === 'this-session') assert.equal(cross.reason, 'session-mismatch');
    else assert.equal(cross.eligible, true, 'only this-session is session-bound');
  }
  const multi = ruleNode('multi', { recall: { positions: ['topic-hit', 'this-session'], text: 'both triggers', sessionId: 'session-A' } });
  assert.equal(ruleRecallEligible(multi, { position: 'topic-hit' }, session, NOW).eligible, true);
  assert.equal(ruleRecallEligible(multi, { positions: ['topic-hit', 'this-session'] }, session, NOW).position, 'topic-hit');
  assert.equal(ruleRecallEligible(multi, { position: 'topic-hit' }, { sessionId: 'session-B' }, NOW).reason, 'session-mismatch');
  assert.equal(ruleRecallEligible(multi, { position: 'task-before' }, session, NOW).reason, 'position-not-selected');
  const noRecall = ruleNode('none', { recall: undefined, proposedRecall: { positions: ['topic-hit'], text: 'only a proposal' } });
  delete noRecall.data.recall;
  assert.equal(ruleRecallEligible(noRecall, { position: 'topic-hit' }, session, NOW).reason, 'missing-recall');
  assert.equal(ruleRecallEligible(ruleNode('draft', {}, { state: 'draft' }), { position: 'topic-hit' }, session, NOW).eligible, false);
});

test('a3-runtime-02 first semantic hit returns one full T3 block bound to the active revision without T1 refs', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const r = h.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(r.status, 'ok');
  assert.equal(r.injected, true);
  assert.equal(r.tier, 3);
  assert.equal(r.messages.length, 1);
  assert.equal(r.items.length, 1);
  assert.deepEqual({ action: r.items[0].action, reason: r.items[0].reason, ruleId: r.items[0].ruleId, revision: r.items[0].revision, position: r.items[0].position }, { action: 'first-inject', reason: 'position-hit', ruleId: 'alpha', revision: 1, position: 'topic-hit' });
  assert.equal(r.items[0].contentDigest, digestOf(node));
  assert.equal(r.messages[0].role, 'user');
  assert.equal(r.messages[0].channel, 'source');
  assert.equal(r.messages[0].source.kind, 'engram-rule-recall');
  assert.equal(r.messages[0].source.ruleWitness.ruleId, 'alpha');
  assert.ok(r.messages[0].content.includes('[engram-rule-recall:v1]'));
  assert.ok(r.messages[0].content.includes(node.data.title));
  assert.ok(r.messages[0].content.includes(node.data.text));
  assert.ok(r.messages[0].content.includes(digestOf(node)));
  assert.equal(Object.hasOwn(r.messages[0], 'refs'), false);
  assert.equal(Object.hasOwn(r, 'cardId'), false);
  assert.equal(hasReason(r, 'position-hit'), true);
  const status = h.gate.ruleRecallStatus(auditAt());
  assert.equal(status.pendingCount, 1);
  assert.equal(status.committedCount, 0);
  assert.equal(status.injected, false);
});

test('a3-runtime-03 a visible witness commits pending and a later resolve skips already-visible', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  const second = h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  assert.equal(second.injected, false);
  assert.equal(second.messages.length, 0);
  assert.equal(hasReason(second, 'pending-committed'), true);
  assert.equal(hasReason(second, 'already-visible'), true);
  const status = h.gate.ruleRecallStatus(auditAt('t2'));
  assert.equal(status.committedCount, 1);
  assert.equal(status.pendingCount, 0);
  assert.equal(status.injected, true);
  const snap = h.gate.ruleRecallAudit(auditAt('t2'));
  assert.equal(snap.committed[0].injectedMessageId, msg.id);
  assert.equal(snap.committed[0].injectedSeq, 1);
  assert.equal(snap.committed[0].injectedEpoch, 'dsh-compaction-v1:0');
  assert.equal(snap.committed[0].firstPosition, 'topic-hit');
  assert.equal(snap.committed[0].lastPosition, 'topic-hit');
});

test('a3-runtime-04 epoch advance with the witness still visible does not rewrite or inject', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  const before = h.gate.ruleRecallAudit(auditAt('t2')).committed[0];
  const identityBefore = JSON.stringify([before.ruleId, before.revision, before.contentDigest, before.injectedEpoch, before.injectedMessageId]);
  const next = h.gate.resolveRuleRecall(auditAt('t3', 'dsh-compaction-v1:1'), request({ visible: { status: 'available', messages: [msg] } }));
  assert.equal(next.injected, false);
  assert.equal(next.messages.length, 0);
  assert.equal(hasReason(next, 'epoch-advanced'), false);
  assert.equal(hasReason(next, 'missing-witness'), false);
  assert.equal(hasReason(next, 'already-visible'), true);
  const after = h.gate.ruleRecallAudit(auditAt('t3', 'dsh-compaction-v1:1')).committed[0];
  assert.equal(JSON.stringify([after.ruleId, after.revision, after.contentDigest, after.injectedEpoch, after.injectedMessageId]), identityBefore);
  assert.equal(after.injectedMessageId, before.injectedMessageId);
  assert.equal(after.injectedEpoch, before.injectedEpoch);
});

test('a3-runtime-05 epoch advance with a missing witness re-injects the same confirmed revision once', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  const next = h.gate.resolveRuleRecall(auditAt('t3', 'dsh-compaction-v1:1', 'session-A'), request({ visible: { status: 'available', messages: [] } }));
  assert.equal(next.messages.length, 1);
  assert.equal(next.items[0].action, 'reinject');
  assert.equal(next.items[0].reason, 'missing-witness');
  assert.equal(next.items[0].ruleId, node.id);
  assert.equal(next.items[0].revision, node.revision);
  assert.equal(next.items[0].contentDigest, digestOf(node));
  assert.equal(hasReason(next, 'epoch-advanced'), true);
  assert.equal(hasReason(next, 'missing-witness'), true);
  assert.equal(next.messages[0].content, first.messages[0].content);
  const again = h.gate.resolveRuleRecall(auditAt('t3', 'dsh-compaction-v1:1'), request({ visible: { status: 'available', messages: [] } }));
  assert.equal(again.messages.length, 0, 'same-turn evidence is not blindly reinjected twice');
});

test('a3-runtime-06 trim or rewrite without an epoch change still detects a missing witness and re-injects', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  const next = h.gate.resolveRuleRecall(auditAt('t3', 'dsh-compaction-v1:0'), request({ visible: { status: 'available', messages: [{ ...msg, content: [{ type: 'text', text: 'trimmed away' }] }] } }));
  assert.equal(next.messages.length, 1);
  assert.equal(next.items[0].action, 'reinject');
  assert.equal(next.items[0].reason, 'missing-witness');
  assert.equal(hasReason(next, 'missing-witness'), true);
  assert.equal(hasReason(next, 'epoch-advanced'), false);
});

test('a3-runtime-07 same turn with two positions injects one rule once', (t) => {
  const node = ruleNode('both', { recall: { positions: ['topic-hit', 'this-session'], text: 'alpha trigger both', sessionId: 'session-A' } });
  const h = harness(t, { nodes: [node] });
  const a = h.gate.resolveRuleRecall(auditAt('t1'), request({ position: 'topic-hit' }));
  assert.equal(a.messages.length, 1);
  assert.equal(a.items[0].position, 'topic-hit');
  const b = h.gate.resolveRuleRecall(auditAt('t1'), request({ position: 'this-session' }));
  assert.equal(b.messages.length, 0);
  assert.equal(hasReason(b, 'pending'), true);
  const msg = hostMessage(a.messages[0]);
  const c = h.gate.resolveRuleRecall(auditAt('t2'), request({ position: 'this-session', visible: { status: 'available', messages: [msg] } }));
  assert.equal(c.messages.length, 0);
  assert.equal(h.gate.ruleRecallStatus(auditAt('t2')).committedCount, 1);
});

test('a3-runtime-08 retired, superseded and old revisions never revive; a new revision must qualify anew', (t) => {
  const retired = ruleNode('retired');
  const superseded = ruleNode('superseded');
  const revised = ruleNode('revised');
  const h = harness(t, { nodes: [retired, superseded, revised] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  assert.equal(first.messages.length, 3);
  const visible = { status: 'available', messages: first.messages.map((message, index) => hostMessage(message, 'host-' + index, index + 1)) };
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible }));
  retired.state = 'retired';
  superseded.state = 'superseded';
  const oldDigest = digestOf(revised);
  revised.revision = 2;
  revised.data = { ...revised.data, text: 'NEW REVISION BODY', recall: { positions: ['task-before'], text: 'new revision trigger only' } };
  const next = h.gate.resolveRuleRecall(auditAt('t3'), request({ visible: { status: 'available', messages: [] } }));
  assert.equal(next.messages.length, 0);
  assert.equal(next.items.length, 0);
  assert.equal(hasReason(next, 'retired'), true);
  assert.equal(hasReason(next, 'superseded'), true);
  assert.equal(hasReason(next, 'version-changed'), true);
  const snap = h.gate.ruleRecallAudit(auditAt('t3'));
  assert.equal(snap.committed.length, 0);
  assert.equal(snap.pending.length, 0);
  assert.notEqual(digestOf(revised), oldDigest);
  assert.equal(JSON.stringify(snap).includes('NEW REVISION BODY'), false);
});

test('a3-runtime-09 visibility unknown conservatively re-injects at most once per epoch and reports degraded', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  const unknown = { status: 'unavailable', messages: undefined };
  const a = h.gate.resolveRuleRecall(auditAt('t3', 'dsh-compaction-v1:0'), request({ visible: unknown }));
  assert.equal(a.visibility, 'unknown');
  assert.equal(a.messages.length, 1);
  assert.equal(a.items[0].action, 'reinject');
  assert.equal(a.items[0].reason, 'visibility-unavailable');
  assert.equal(a.items[0].degraded, true);
  assert.equal(a.degraded, true);
  assert.equal(hasReason(a, 'visibility-unavailable'), true);
  const b = h.gate.resolveRuleRecall(auditAt('t3', 'dsh-compaction-v1:0'), request({ visible: unknown }));
  assert.equal(b.messages.length, 0);
  assert.equal(b.degraded, false);
  assert.equal(hasReason(b, 'unknown-already-retried'), true);
  const c = h.gate.resolveRuleRecall(auditAt('t4', 'dsh-compaction-v1:0'), request({ visible: unknown }));
  assert.equal(c.messages.length, 0);
  assert.equal(hasReason(c, 'unknown-already-retried'), true);
  const d = h.gate.resolveRuleRecall(auditAt('t5', 'dsh-compaction-v1:1'), request({ visible: unknown }));
  assert.equal(d.messages.length, 1);
  assert.equal(d.visibility, 'unknown');
  assert.equal(d.degraded, true);
  assert.equal(d.items[0].reason, 'visibility-unavailable');
});

test('a3-runtime-10 char and token budget exhaustion returns no partial block and leaves the ledger unchanged', (t) => {
  const node = ruleNode('alpha');
  const chars = harness(t, { nodes: [node], ruleRecall: { maxCharsPerRule: 20 } });
  const a = chars.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(a.injected, false);
  assert.equal(a.messages.length, 0);
  assert.equal(a.status, 'suppressed');
  assert.equal(a.reason, 'budget_exhausted');
  assert.equal(hasReason(a, 'budget_exhausted'), true);
  assert.equal(chars.gate.ruleRecallStatus(auditAt()).pendingCount, 0);
  assert.equal(chars.gate.ruleRecallStatus(auditAt()).committedCount, 0);
  const tokens = harness(t, { nodes: [node], gateOptions: { countTokens: () => 100 }, ruleRecall: { maxTokensPerTurn: 50 } });
  const b = tokens.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(b.injected, false);
  assert.equal(b.messages.length, 0);
  assert.equal(hasReason(b, 'budget_exhausted'), true);
  assert.equal(tokens.gate.ruleRecallAudit(auditAt()).pending.length, 0);
});

test('a3-runtime-11 disabled disclosure switch and paused semantic provider return no messages and do not consume pending', (t) => {
  const node = ruleNode('alpha');
  const off = harness(t, { nodes: [node], switches: { 'retrieval.disclosure': false } });
  const a = off.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(a.status, 'paused');
  assert.equal(a.injected, false);
  assert.equal(a.messages.length, 0);
  assert.equal(hasReason(a, 'paused'), true);
  assert.equal(off.gate.ruleRecallAudit(auditAt()).pending.length, 0);
  const paused = harness(t, { nodes: [node] });
  paused.behavior.semantic = 'paused';
  const b = paused.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(b.status, 'paused');
  assert.equal(b.messages.length, 0);
  assert.equal(hasReason(b, 'paused'), true);
  assert.equal(paused.gate.ruleRecallAudit(auditAt()).pending.length, 0);
  const stepPaused = harness(t, { nodes: [node] });
  stepPaused.behavior.step = 'paused';
  const c = stepPaused.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(c.status, 'paused');
  assert.equal(c.messages.length, 0);
});

test('a3-runtime-12 audit is bounded read-only metadata with the closed reason vocabulary and no body', (t) => {
  for (const reason of ['position-hit', 'already-visible', 'missing-witness', 'epoch-advanced', 'retired', 'budget_exhausted', 'visibility-unavailable']) {
    assert.ok(Object.values(RULE_RECALL_REASONS).includes(reason), reason);
  }
  assert.deepEqual(RULE_RECALL_DEFAULTS, { maxRulesPerCall: 3, maxCharsPerRule: 6000, maxTokensPerTurn: 4000, maxTokensPerEpoch: 12000 });
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  const full = h.gate.ruleRecallAudit(auditAt('t2'));
  assert.equal(hasReason(full, 'position-hit'), true);
  assert.equal(full.audit.some((entry) => entry.reason === 'pending-committed'), true);
  const entry = full.audit.find((item) => item.reason === 'position-hit');
  for (const key of ['seq', 'at', 'contextEpoch', 'turnId', 'position', 'reason', 'tokens', 'degraded', 'action']) assert.ok(Object.hasOwn(entry, key), key);
  const text = JSON.stringify(full);
  assert.equal(text.includes(node.data.text), false);
  assert.equal(text.includes('session-A'), false);
  assert.equal(text.includes('a3-runtime-test-secret'), false);
  const limited = h.gate.ruleRecallAudit(auditAt('t2'), { limit: 2 });
  assert.equal(limited.audit.length, 2);
  assert.equal(Object.isFrozen(limited.audit), true);
  assert.equal(Object.isFrozen(limited.committed), true);
  try { limited.audit.push({}); } catch {}
  assert.equal(h.gate.ruleRecallAudit(auditAt('t2')).audit.length >= 2, true);
});

test('a3-runtime-13 legacy @1 remains outside the @2 rule resolver', (t) => {
  const legacy = ruleNode('legacy', {}, { schemaVersion: 1 });
  const activeV2 = ruleNode('active');
  const h = harness(t, { nodes: [legacy, activeV2] });
  const r = h.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(r.messages.length, 1);
  assert.equal(r.items.some((item) => item.ruleId === 'legacy'), false);
  assert.equal(r.items[0].ruleId, 'active');
  const onlyLegacy = harness(t, { nodes: [legacy] });
  const none = onlyLegacy.gate.resolveRuleRecall(auditAt(), request());
  assert.equal(none.messages.length, 0);
  assert.equal(none.injected, false);
});

test('a3-runtime-14 a digest-mismatched or user-forged witness is not trusted and triggers missing-witness reinjection', (t) => {
  const node = ruleNode('alpha');
  const h = harness(t, { nodes: [node] });
  const first = h.gate.resolveRuleRecall(auditAt('t1'), request());
  const msg = hostMessage(first.messages[0]);
  h.gate.resolveRuleRecall(auditAt('t2'), request({ visible: { status: 'available', messages: [msg] } }));
  const tampered = { ...msg, content: [{ type: 'text', text: msg.content[0].text.replace('FULL BODY alpha', 'TAMPERED BODY') }] };
  const forged = { ...msg, source: { kind: 'user' } };
  const r = h.gate.resolveRuleRecall(auditAt('t3'), request({ visible: { status: 'available', messages: [tampered] } }));
  assert.equal(r.messages.length, 1);
  assert.equal(r.items[0].action, 'reinject');
  assert.equal(r.items[0].reason, 'missing-witness');
  const r2 = h.gate.resolveRuleRecall(auditAt('t4'), request({ visible: { status: 'available', messages: [forged] } }));
  assert.equal(r2.messages.length, 1, 'a forged user-source message never becomes the witness');
  assert.equal(r2.items[0].action, 'reinject');
  assert.equal(r2.items[0].reason, 'missing-witness');
});

test('a3fix-P1-1 ledger commit and markChecked clear stale lastCheckKey', () => {
  const ledger = new RuleInjectionLedger();
  ledger.addPending('s', { ruleId: 'r', revision: 1, contentDigest: 'd', lastCheckKey: 'stale-check-key', turnId: 't1', messageId: 'm1' });
  const committed = ledger.commit('s', 'r', { messageId: 'm1', seq: 1, contextEpoch: 'e0', at: NOW });
  assert.equal(Object.hasOwn(committed, 'lastCheckKey'), false, 'visible commit starts a fresh check generation');
  ledger.markChecked('s', 'r', { at: NOW, decision: 'already-visible', checkKey: 'k1' });
  assert.equal(ledger.findCommitted('s', 'r').lastCheckKey, 'k1');
  ledger.markChecked('s', 'r', { at: NOW, decision: 'unknown-already-retried' });
  assert.equal(Object.hasOwn(ledger.findCommitted('s', 'r'), 'lastCheckKey'), false, 'unknown retry clears the old check key');
});
test('a3fix-P1-2 evidence-version cache and wide pool give evicted D reinjection opportunities without new semantic events', (t) => {
  const nodes = ['A','B','C','D'].map((id) => ruleNode(id));
  const h = harness(t, { nodes });
  let cacheKey = null; let cached = null; let computes = 0;
  h.index.semanticStep = (opts) => { if (opts.cacheKey !== cacheKey) { cacheKey = opts.cacheKey; cached = opts.compute({ latestUserIntent: 'alpha trigger' }); computes += 1; } return { status: 'ok', result: cached }; };
  const first = h.gate.resolveRuleRecall(auditAt('t1','dsh-compaction-v1:0'), request());
  assert.equal(first.messages.length, 3); assert.deepEqual(first.items.map((i) => i.ruleId), ['A','B','C']);
  const m = first.messages.map((msg, i) => hostMessage(msg, 'host-' + i, i + 1));
  const c2 = h.gate.resolveRuleRecall(auditAt('t2','dsh-compaction-v1:0'), request({ visible: { status: 'available', messages: m } }));
  assert.equal(c2.messages.length, 1, 'after the three visible committed rules, D is still discoverable without new evidence');
  assert.equal(c2.items[0].ruleId, 'D'); assert.equal(c2.items[0].action, 'first-inject'); assert.equal(c2.items[0].reason, 'position-hit');
  assert.ok(computes >= 2, 'commit/pending evidence version advances the cache key');
  const dmsg = hostMessage(c2.messages[0], 'host-d', 10);
  const c3 = h.gate.resolveRuleRecall(auditAt('t3','dsh-compaction-v1:0'), request({ visible: { status: 'available', messages: [...m, dmsg] } }));
  assert.equal(c3.messages.length, 0); assert.equal(h.gate.ruleRecallAudit(auditAt('t3')).committed.length, 4);
  const trimC = h.gate.resolveRuleRecall(auditAt('t4','dsh-compaction-v1:0'), request({ visible: { status: 'available', messages: m.slice(0,2) } }));
  assert.ok(trimC.items.some((i) => i.ruleId === 'C' && i.action === 'reinject')); assert.ok(trimC.items.some((i) => i.ruleId === 'D' && i.action === 'reinject'), 'D keeps its reinjection opportunity when C is trimmed');
  const restoreC = h.gate.resolveRuleRecall(auditAt('t5','dsh-compaction-v1:0'), request({ visible: { status: 'available', messages: [m[0], m[1], m[2]] } }));
  assert.ok(restoreC.items.some((i) => i.ruleId === 'D' && i.action === 'reinject'), 'restoring C again does not lock D out');
  assert.equal(restoreC.items.some((i) => i.ruleId === 'C' || i.ruleId === 'A' || i.ruleId === 'B'), false, 'visible rules never enter T3 reinjection');
  assert.ok(computes >= 3, 'clip/commit changes witness set and evidence version');
});
