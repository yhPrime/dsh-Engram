// M7.1 A3: CommandApi requires confirmationDigest and a trusted context for rule.activate;
// it clears browser actor/reason and preserves real RulePack errors without wrapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ruleConfirmationDigest, ruleActivationFingerprint, readRuleActivationConfirmation } from 'engram-contracts';
import { CommandApi, CommandApiError } from '../src/index.js';
import { RulePackError } from '../../../packs/rule/src/index.js';
import { bootRule } from '../../../packs/rule/test/helpers.js';

const DATA = { title: '回答格式', text: '用户明确要求：所有回答先给结论。', recall: { positions: ['task-before'], text: '回答前检查格式规则' } };
const digestOf = (node) => ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
const cErr = (code) => (error) => error instanceof CommandApiError && error.code === code;

function makeStubs() {
  const calls = [];
  const pack = (group, methods) => {
    const obj = {};
    for (const method of methods) {
      obj[method] = (input) => { const result = { group, method, input }; calls.push({ group, method, input, result }); return result; };
    }
    return obj;
  };
  const memoryPack = pack('memory', ['promote', 'approveBatch', 'reject', 'retire']);
  const experiencePack = pack('experience', ['verify', 'activate', 'retire', 'weaken', 'supersede', 'addSource', 'attachEvidence', 'recordOutcome']);
  const skillPack = pack('skill', ['draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise']);
  const switches = { get() { return undefined; }, isEnabled() { return true; }, setEnabled() {}, clearOverride() {} };
  return { calls, memoryPack, experiencePack, skillPack, switches };
}

function apiWithPack(b) {
  const stubs = makeStubs();
  return { api: new CommandApi({ memoryPack: stubs.memoryPack, experiencePack: stubs.experiencePack, skillPack: stubs.skillPack, rulePack: b.pack, switches: b.switches }), stubs };
}

test('M7.1-C1 listActions keeps the old 20 actions and adds confirmationDigest only to rule.activate required (last) plus the new a2 rule.capture', () => {
  const stubs = makeStubs();
  const api = new CommandApi({ memoryPack: stubs.memoryPack, experiencePack: stubs.experiencePack, skillPack: stubs.skillPack, rulePack: { capture() {}, activate() {}, retire() {} }, switches: stubs.switches });
  const actions = api.listActions();
  assert.equal(actions.length, 25);
  assert.deepEqual(actions.map((item) => item.action), [
    'memory.promote', 'memory.approve-batch', 'memory.reject', 'memory.retire', 'experience.verify', 'experience.activate', 'experience.retire', 'experience.weaken', 'experience.supersede',
    'experience.addSource', 'experience.attachEvidence', 'experience.recordOutcome', 'skill.draft', 'skill.import',
    'skill.activate', 'skill.deprecate', 'skill.retire', 'skill.restore', 'skill.revise', 'rule.activate', 'rule.retire', 'rule.capture',
    'controls.setEnabled', 'controls.clearOverride', 'skill.reviewBatch',
  ]);
  const activate = actions.find((item) => item.action === 'rule.activate');
  assert.equal(activate.group, 'inbox');
  assert.equal(activate.uiSwitch, 'ui.inbox');
  assert.deepEqual(activate.required, ['nodeId', 'expectedRevision', 'reviewer', 'confirmationDigest']);
  const retire = actions.find((item) => item.action === 'rule.retire');
  assert.equal(retire.group, 'inbox');
  assert.equal(retire.uiSwitch, 'ui.inbox');
  assert.deepEqual(retire.required, ['nodeId', 'expectedRevision']);
  assert.equal(actions.filter((item) => item.required.includes('confirmationDigest')).length, 1);
  assert.deepEqual(actions.find((item) => item.action === 'skill.activate').required, ['nodeId', 'expectedRevision', 'reviewer']);
});

test('M7.1-C2 missing/blank/wrong-type confirmationDigest is COMMAND_INVALID before delegation; malformed hex and extra fields are rejected by the real pack with zero writes', async (t) => {
  const b = await bootRule(t);
  const { api } = apiWithPack(b);
  const draft = b.pack.capture(DATA);
  const digest = digestOf(draft);
  const context = { actor: 'ui:inbox' };
  const base = { nodeId: draft.id, expectedRevision: 1, reviewer: 'alice' };
  for (const value of [undefined, '', '   ', null, 7, {}, []]) {
    assert.throws(() => api.execute('rule.activate', { ...base, confirmationDigest: value }, context), cErr('COMMAND_INVALID'), String(value));
  }
  assert.throws(() => api.execute('rule.activate', base, context), cErr('COMMAND_INVALID'));
  for (const value of ['a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), ' ' + digest]) {
    assert.throws(() => api.execute('rule.activate', { ...base, confirmationDigest: value }, context), (error) => error instanceof RulePackError && error.code === 'RULE_CONFIRMATION_INVALID', value);
  }
  assert.throws(() => api.execute('rule.activate', { ...base, confirmationDigest: digest, extra: true }, context), (error) => error instanceof RulePackError && error.code === 'RULE_INVALID');
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.equal(b.pack.get(draft.id).revision, 1);
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 0);
  assert.equal(b.gate.listCommands().length, 0, 'capture has no commandId and no rejected activation ran a transition');
});

test('M7.1-C3 rule.activate needs a trusted context; browser actor/reason are discarded, context fields are bound, and real RulePack errors bubble unchanged', async (t) => {
  const b = await bootRule(t);
  const { api } = apiWithPack(b);
  const draft = b.pack.capture(DATA);
  const digest = digestOf(draft);
  const input = { nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', note: 'I read the whole text', confirmationDigest: digest };
  for (const context of [undefined, {}, { actor: '   ' }, { actor: 42 }]) {
    assert.throws(() => api.execute('rule.activate', input, context), cErr('COMMAND_CONFIRMATION_CONTEXT_REQUIRED'), JSON.stringify(context));
  }
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 0);

  const spoofed = { ...input, actor: 'browser:evil', reason: 'browser:spoof' };
  const active = api.execute('rule.activate', spoofed, { actor: 'ui:inbox', reason: 'ui:rule.activate' });
  assert.equal(active.state, 'active');
  assert.equal(spoofed.actor, 'browser:evil', 'caller input is not mutated');
  const review = b.governance.listReviews({ nodeId: draft.id })[0];
  const envelope = readRuleActivationConfirmation(review.note);
  assert.equal(envelope.confirmedVia, 'ui:inbox');
  assert.equal(envelope.userNote, 'I read the whole text');
  assert.equal(envelope.confirmationDigest, digest);
  assert.equal(envelope.requestFingerprint, ruleActivationFingerprint({ ...input, note: 'I read the whole text', actor: 'ui:inbox', reason: 'ui:rule.activate' }));
  const lastRevision = b.graph.listRevisions(draft.id).at(-1);
  assert.equal(lastRevision.actor, 'ui:inbox');
  assert.equal(lastRevision.reason, 'ui:rule.activate');
  assert.equal(lastRevision.state, 'active');

  const second = b.pack.capture(DATA);
  const secondActive = api.execute('rule.activate', { ...input, nodeId: second.id, expectedRevision: second.revision, note: undefined, confirmationDigest: digestOf(second), reason: 'browser:spoof' }, { actor: 'ui:inbox' });
  assert.equal(secondActive.state, 'active');
  assert.equal(b.graph.listRevisions(second.id).at(-1).actor, 'ui:inbox');
  assert.equal(b.graph.listRevisions(second.id).at(-1).reason, 'ui:rule.activate', 'trusted actor without reason uses the action default');
  assert.equal(readRuleActivationConfirmation(b.governance.listReviews({ nodeId: second.id })[0].note).confirmedVia, 'ui:inbox');

  const third = b.pack.capture(DATA);
  let caught;
  try {
    api.execute('rule.activate', { ...input, nodeId: third.id, expectedRevision: third.revision, confirmationDigest: 'f'.repeat(64) }, { actor: 'ui:inbox' });
  } catch (error) { caught = error; }
  assert.ok(caught instanceof RulePackError, 'real pack error type is preserved');
  assert.equal(caught.code, 'RULE_CONFIRMATION_STALE');
  assert.equal(b.pack.get(third.id).state, 'draft');
  assert.equal(b.governance.listReviews({ nodeId: third.id }).length, 0);
});

test('M7.1-C4 rule.retire keeps its legacy optional-context semantics; non-rule actions are unaffected by the new rule.activate context rule', async (t) => {
  const b = await bootRule(t);
  const { api, stubs } = apiWithPack(b);
  const legacy = b.pack.capture(DATA);
  const retired = api.execute('rule.retire', { nodeId: legacy.id, expectedRevision: 1, reason: 'legacy user reason' });
  assert.equal(retired.state, 'retired');
  const legacyRevision = b.graph.listRevisions(legacy.id).at(-1);
  assert.equal(legacyRevision.actor, 'rule-pack');
  assert.equal(legacyRevision.reason, 'legacy user reason');

  const contextual = b.pack.capture(DATA);
  const retired2 = api.execute('rule.retire', { nodeId: contextual.id, expectedRevision: 1, reason: 'browser spoof' }, { actor: 'ui:inbox', reason: 'ui:rule.retire' });
  assert.equal(retired2.state, 'retired');
  const contextRevision = b.graph.listRevisions(contextual.id).at(-1);
  assert.equal(contextRevision.actor, 'ui:inbox');
  assert.equal(contextRevision.reason, 'ui:rule.retire');

  const memoryInput = { nodeId: 'x', expectedRevision: 1, reviewer: 'alice', actor: 'legacy-actor', reason: 'legacy-reason' };
  const memoryResult = api.execute('memory.promote', memoryInput);
  assert.equal(memoryResult.group, 'memory');
  assert.deepEqual(memoryResult.input, memoryInput, 'non-rule actions keep browser-provided fields and no trusted context is required');
  const called = stubs.calls.at(-1);
  assert.equal(called.method, 'promote');
  assert.equal(called.input.actor, 'legacy-actor');
  assert.equal(called.input.reason, 'legacy-reason');
  const skillResult = api.execute('skill.activate', { nodeId: 's', expectedRevision: 2, reviewer: 'carol' });
  assert.equal(skillResult.group, 'skill');
  assert.equal(stubs.calls.at(-1).method, 'activate');
});
