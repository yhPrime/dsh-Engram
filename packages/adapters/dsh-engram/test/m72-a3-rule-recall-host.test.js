// M7.2a3 host pre-step wiring: real runtime, real visible messages, compaction epochs and two-phase ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import {
  createPreStepHandler, createCompactionEpochTracker, DSH_COMPACTION_EPOCH_PREFIX,
  RULE_RECALL_SOURCE_KIND,
} from '../host-hooks.js';
import { readRuleRecallWitness } from '../../../contracts/src/index.js';

const AGENT_ID = 'm72-a3-host-session';
const QUERY = 'alpha orbit trigger directive';
const RULE_ID = 'rule:a3:host';
function user(id, text = QUERY) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function auditAt(epoch = 0, turnId = '1') { return { sessionId: AGENT_ID, turnId, contextEpoch: DSH_COMPACTION_EPOCH_PREFIX + String(epoch) }; }
function ruleData(over = {}) {
  return {
    title: 'Alpha orbit rule', text: '用户明确要求：ORBITRULE 完整正文必须直接可见。',
    recall: { positions: ['topic-hit'], text: 'alpha orbit trigger directive' }, ...over,
  };
}
function ruleMessage(out) { return out.messages.find((message) => message && message.source && message.source.kind === RULE_RECALL_SOURCE_KIND); }
function textOfMessage(message) { return Array.isArray(message.content) ? message.content.map((block) => block.text).join('\n') : String(message.content ?? ''); }
async function bootRuntime(t, { rules = [], memoryText = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72-a3-host-'));
  const rt = await createEngramRuntime({ dataRoot: root });
  const warnings = [];
  t.after(async () => {
    try { await rt.dispose(); } catch {}
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch {}
  });
  if (memoryText !== null) {
    const memory = rt.services.memoryPack.capture({ text: memoryText });
    rt.services.memoryPack.promote({ nodeId: memory.id, expectedRevision: memory.revision, reviewer: 'a3-host-fixture' });
  }
  for (const rule of rules) {
    rt.services.gamGraph.createNode({
      id: rule.id, typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: rule.data ?? ruleData(),
    });
  }
  if (memoryText !== null || rules.length > 0) await rt.services.indexEngine.rebuild();
  const tracker = createCompactionEpochTracker();
  const contexts = new WeakMap();
  const made = [];
  let seq = 0;
  const createUserMessage = (input) => { seq += 1; const message = { id: 'a3-host-made-' + seq, role: 'user', ...input }; made.push(message); return message; };
  const handler = createPreStepHandler({
    getRuntime: async () => rt, createUserMessage, compactionTracker: tracker, auditContexts: contexts,
    logger: { warn(...args) { warnings.push(args); } },
  });
  return { root, rt, tracker, contexts, made, handler, warnings };
}
const decisionOf = (messages) => ({ kind: 'continue', messages: [...messages] });

test('a3-host-01 a real successful CompactionTracker event reaches epoch one and the pre-step uses it for T3 recall', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  assert.equal(h.tracker.observe({ id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'host-compact-1' } }), true);
  assert.equal(h.tracker.countFor(AGENT_ID), 1);
  assert.equal(h.tracker.epochFor(AGENT_ID), 'dsh-compaction-v1:1');
  const msg = user('a3-host-u1');
  const agent = { id: AGENT_ID };
  const out = await h.handler({ agent, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  assert.notEqual(out, undefined);
  assert.deepEqual(h.contexts.get(agent), { sessionId: AGENT_ID, turnId: '1', contextEpoch: 'dsh-compaction-v1:1' });
  assert.equal(out.messages.length, 2);
  const t3 = ruleMessage(out);
  assert.ok(t3);
  assert.equal(t3.source.kind, 'engram-rule-recall');
  const witness = readRuleRecallWitness(t3);
  assert.notEqual(witness, null);
  assert.equal(witness.ruleId, RULE_ID);
  assert.equal(witness.position, 'topic-hit');
  assert.equal(textOfMessage(t3).includes('ORBITRULE'), true);
  const status = h.rt.services.disclosureGate.ruleRecallStatus(auditAt(1));
  assert.equal(status.pendingCount, 1);
  assert.equal(status.committedCount, 0);
  assert.equal(status.injected, false);
  assert.equal(h.rt.services.disclosureGate.ruleRecallAudit(auditAt(1)).pending[0].epoch, 'dsh-compaction-v1:1');
  assert.equal(h.made.includes(t3), true);
});

test('a3-host-02 the next pre-step sees the T3 witness, commits pending and skips without a new message', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  const msg = user('a3-host-u2');
  const firstDecision = decisionOf([msg]);
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => firstDecision);
  const t3 = ruleMessage(first);
  assert.ok(t3);
  const madeAfterFirst = h.made.length;
  const secondMessages = [...first.messages];
  const secondDecision = decisionOf(secondMessages);
  const second = await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: secondMessages }, async () => secondDecision);
  assert.equal(second, secondDecision, 'witness present returns the exact original decision with no new rule message');
  assert.equal(h.made.length, madeAfterFirst);
  const status = h.rt.services.disclosureGate.ruleRecallStatus(auditAt(0, '2'));
  assert.equal(status.pendingCount, 0);
  assert.equal(status.committedCount, 1);
  assert.equal(status.injected, true);
  const committed = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(0, '2')).committed[0];
  assert.equal(committed.injectedMessageId, t3.id);
  assert.equal(committed.injectedEpoch, 'dsh-compaction-v1:0');
  const events = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(0, '2')).audit;
  assert.equal(events.some((entry) => entry.reason === 'pending-committed'), true);
  assert.equal(events.some((entry) => entry.reason === 'already-visible'), true);
});

test('a3-host-03 epoch advance with the same T3 still visible does not reinject or rewrite its identity', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  const msg = user('a3-host-u3');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  const t3 = ruleMessage(first);
  await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: first.messages }, async () => decisionOf(first.messages));
  const before = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(0, '2')).committed[0];
  assert.equal(h.tracker.observe({ id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'host-compact-3' } }), true);
  const madeBefore = h.made.length;
  const thirdDecision = decisionOf(first.messages);
  const third = await h.handler({ agent: { id: AGENT_ID }, turn: 3, messages: first.messages }, async () => thirdDecision);
  assert.equal(third, thirdDecision);
  assert.equal(h.made.length, madeBefore);
  const after = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(1, '3')).committed[0];
  assert.equal(after.injectedMessageId, before.injectedMessageId);
  assert.equal(after.injectedEpoch, before.injectedEpoch);
  assert.equal(after.revision, before.revision);
  assert.equal(after.contentDigest, before.contentDigest);
  const epochOne = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(1, '3')).audit.filter((entry) => entry.contextEpoch === 'dsh-compaction-v1:1');
  assert.equal(epochOne.some((entry) => entry.reason === 'already-visible'), true);
  assert.equal(epochOne.some((entry) => entry.reason === 'missing-witness'), false);
  assert.equal(epochOne.some((entry) => entry.reason === 'epoch-advanced'), false);
});

test('a3-host-04 a missing witness after compaction re-injects the same confirmed revision through the host', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  const msg = user('a3-host-u4');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  const original = ruleMessage(first);
  await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: first.messages }, async () => decisionOf(first.messages));
  assert.equal(h.tracker.observe({ id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'host-compact-4' } }), true);
  const thirdDecision = decisionOf([msg]);
  const third = await h.handler({ agent: { id: AGENT_ID }, turn: 3, messages: [msg] }, async () => thirdDecision);
  assert.notEqual(third, thirdDecision);
  assert.equal(third.messages.length, 2);
  const reinjected = ruleMessage(third);
  assert.ok(reinjected);
  assert.notEqual(reinjected, original);
  assert.deepEqual(reinjected.content, original.content);
  const before = readRuleRecallWitness(original);
  const after = readRuleRecallWitness(reinjected);
  assert.equal(after.ruleId, before.ruleId);
  assert.equal(after.revision, before.revision);
  assert.equal(after.contentDigest, before.contentDigest);
  assert.equal(after.text, before.text);
  const audit = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(1, '3'));
  assert.equal(audit.audit.some((entry) => entry.contextEpoch === 'dsh-compaction-v1:1' && entry.reason === 'epoch-advanced'), true);
  assert.equal(audit.audit.some((entry) => entry.contextEpoch === 'dsh-compaction-v1:1' && entry.reason === 'missing-witness'), true);
  assert.equal(audit.pending[0].action, 'reinject');
});

test('a3-host-05 an epoch-stable trim or rewrite with no witness also re-injects through the host', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  const msg = user('a3-host-u5');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  const original = ruleMessage(first);
  await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: first.messages }, async () => decisionOf(first.messages));
  assert.equal(h.tracker.countFor(AGENT_ID), 0, 'no compaction happened');
  const thirdDecision = decisionOf([msg]);
  const third = await h.handler({ agent: { id: AGENT_ID }, turn: 3, messages: [msg] }, async () => thirdDecision);
  assert.notEqual(third, thirdDecision);
  assert.equal(third.messages.length, 2);
  assert.deepEqual(ruleMessage(third).content, original.content);
  const events = h.rt.services.disclosureGate.ruleRecallAudit(auditAt(0, '3')).audit.filter((entry) => entry.turnId === '3');
  assert.equal(events.some((entry) => entry.reason === 'missing-witness'), true);
  assert.equal(events.some((entry) => entry.reason === 'epoch-advanced'), false);
});

test('a3-host-06 visibility unavailable conservatively reinjects once per epoch as degraded unknown', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  const msg = user('a3-host-u6');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  const t3 = ruleMessage(first);
  await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: [msg, t3] }, async () => decisionOf([msg, t3]));
  const gate = h.rt.services.disclosureGate;
  const request = { position: 'topic-hit', visible: { status: 'unavailable' } };
  const a = gate.resolveRuleRecall(auditAt(0, '3'), request);
  assert.equal(a.visibility, 'unknown');
  assert.equal(a.degraded, true);
  assert.equal(a.messages.length, 1);
  assert.equal(a.items[0].reason, 'visibility-unavailable');
  const b = gate.resolveRuleRecall(auditAt(0, '4'), request);
  assert.equal(b.messages.length, 0);
  assert.equal(b.visibility, 'unknown');
  assert.equal(b.audit.some((entry) => entry.reason === 'unknown-already-retried'), true);
  assert.equal(h.tracker.observe({ id: AGENT_ID }, { type: 'compaction/end', data: { compactionId: 'host-compact-6' } }), true);
  const c = gate.resolveRuleRecall(auditAt(1, '5'), request);
  assert.equal(c.messages.length, 1);
  assert.equal(c.degraded, true);
  assert.equal(c.items[0].reason, 'visibility-unavailable');
  assert.equal(c.visibility, 'unknown');
});

test('a3-host-07 retired and superseded rules are dropped by host reconciliation and the old versions never revive', async (t) => {
  const secondId = 'rule:a3:host-second';
  const h = await bootRuntime(t, { rules: [
    { id: RULE_ID, data: ruleData({ title: 'Alpha orbit rule A', recall: { positions: ['topic-hit'], text: 'alpha orbit trigger directive retired-case' } }) },
    { id: secondId, data: ruleData({ title: 'Alpha orbit rule B', recall: { positions: ['topic-hit'], text: 'alpha orbit trigger directive superseded-case' } }) },
  ] });
  const msg = user('a3-host-u7');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  assert.equal(first.messages.filter((message) => message.source?.kind === RULE_RECALL_SOURCE_KIND).length, 2);
  await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: first.messages }, async () => decisionOf(first.messages));
  assert.equal(h.rt.services.disclosureGate.ruleRecallStatus(auditAt(0, '2')).committedCount, 2);
  const graph = h.rt.services.gamGraph;
  const retired = graph.getNode(RULE_ID);
  const superseded = graph.getNode(secondId);
  graph.transitionNode({ nodeId: RULE_ID, expectedRevision: retired.revision, toState: 'retired' });
  graph.transitionNode({ nodeId: secondId, expectedRevision: superseded.revision, toState: 'superseded' });
  const thirdDecision = decisionOf([msg]);
  const third = await h.handler({ agent: { id: AGENT_ID }, turn: 3, messages: [msg] }, async () => thirdDecision);
  assert.equal(third, thirdDecision);
  const gate = h.rt.services.disclosureGate;
  const status = gate.ruleRecallStatus(auditAt(0, '3'));
  assert.equal(status.committedCount, 0);
  assert.equal(status.pendingCount, 0);
  assert.equal(status.injected, false);
  const reasons = gate.ruleRecallAudit(auditAt(0, '3')).audit.filter((entry) => entry.turnId === '3').map((entry) => entry.reason);
  assert.ok(reasons.includes('retired'));
  assert.ok(reasons.includes('superseded'));
  assert.equal(JSON.stringify(gate.ruleRecallAudit(auditAt(0, '3'))).includes('ORBITRULE'), false);
});

test('a3-host-08 pending is not injected in the ledger; without the witness on the real visible surface it never commits', async (t) => {
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  const msg = user('a3-host-u8');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  const gate = h.rt.services.disclosureGate;
  assert.equal(h.made.length, 1);
  assert.equal(gate.ruleRecallStatus(auditAt(0, '1')).pendingCount, 1);
  assert.equal(gate.ruleRecallStatus(auditAt(0, '1')).committedCount, 0);
  assert.equal(gate.ruleRecallStatus(auditAt(0, '1')).injected, false);
  assert.equal(gate.ruleRecallAudit(auditAt(0, '1')).committed.length, 0);
  const secondDecision = decisionOf([msg]);
  const second = await h.handler({ agent: { id: AGENT_ID }, turn: 2, messages: [msg] }, async () => secondDecision);
  assert.notEqual(second, secondDecision, 'the prior pending expired; a new pending may be constructed');
  assert.equal(second.messages.length, 2);
  assert.equal(h.made.length, 2);
  assert.equal(gate.ruleRecallStatus(auditAt(0, '2')).pendingCount, 1);
  assert.equal(gate.ruleRecallStatus(auditAt(0, '2')).committedCount, 0);
  assert.equal(gate.ruleRecallAudit(auditAt(0, '2')).committed.length, 0);
  assert.equal(gate.ruleRecallAudit(auditAt(0, '2')).pending[0].action, 'first-inject');
});

test('a3-host-09 old T1 and @2 T3 coexist without duplicate rule cards; disclosure or embedding off injects nothing', async (t) => {
  const memoryText = 'Hyperion launch protocol requires brass telescope directive';
  const h = await bootRuntime(t, { rules: [{ id: RULE_ID, data: ruleData({ title: 'Hyperion orbit rule', recall: { positions: ['topic-hit'], text: 'Hyperion launch protocol directive' } }) }], memoryText });
  const msg = user('a3-host-u9', 'Hyperion launch protocol directive');
  const first = await h.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [msg] }, async () => decisionOf([msg]));
  const t1 = first.messages.find((message) => message.source?.kind === 'engram-disclosure');
  const t3s = first.messages.filter((message) => message.source?.kind === RULE_RECALL_SOURCE_KIND);
  assert.ok(t1, 'the legacy T1 card still surfaces an @1 memory: ' + JSON.stringify(first.messages.map((message) => ({ kind: message.source?.kind, text: textOfMessage(message).slice(0, 160) }))));
  assert.equal(t3s.length, 1);
  assert.equal(textOfMessage(t3s[0]).includes('ORBITRULE'), true);
  const textOf = textOfMessage;
  assert.equal(textOf(t1).includes('ORBITRULE'), false, '@2 rule body stays out of the generic T1 card');
  assert.equal(textOf(t1).includes(RULE_ID), false);
  const gate = h.rt.services.disclosureGate;
  assert.equal(gate.ruleRecallStatus(auditAt(0, '1')).pendingCount, 1);
  assert.equal(first.messages.filter((message) => message.source?.kind === 'engram-disclosure').length, 1, 'one legacy T1 card only');

  const off = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  off.rt.services.featureSwitches.setEnabled('retrieval.disclosure', false);
  const offMsg = user('a3-host-u9-off');
  const offDecision = decisionOf([offMsg]);
  const offOut = await off.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [offMsg] }, async () => offDecision);
  assert.equal(offOut, offDecision);
  assert.equal(off.made.length, 0);
  assert.equal(off.rt.services.disclosureGate.ruleRecallStatus(auditAt(0, '1')).pendingCount, 0);

  const stopped = await bootRuntime(t, { rules: [{ id: RULE_ID }] });
  stopped.rt.services.featureSwitches.setEnabled('retrieval.embedding', false);
  const stoppedMsg = user('a3-host-u9-stop');
  const stoppedDecision = decisionOf([stoppedMsg]);
  const stoppedOut = await stopped.handler({ agent: { id: AGENT_ID }, turn: 1, messages: [stoppedMsg] }, async () => stoppedDecision);
  assert.equal(stoppedOut, stoppedDecision);
  assert.equal(stopped.made.length, 0);
  assert.equal(stopped.rt.services.disclosureGate.ruleRecallStatus(auditAt(0, '1')).pendingCount, 0);
});
