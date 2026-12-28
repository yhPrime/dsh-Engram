import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { skillPackPlugin } from '../../../packs/skill/src/index.js';
import { rulePackPlugin } from '../../../packs/rule/src/index.js';
import { registerUiDefinition } from '../../../ui/ui-shell/src/index.js';
import { commandApiPlugin, COMMAND_API_SERVICE, CommandApiError, CommandApi } from '../src/index.js';
import { ruleConfirmationDigest } from 'engram-contracts';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7c-command-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(rulePackPlugin).whenReady();
  const switches = kernel.ctx.get('featureSwitches');
  registerUiDefinition(switches);
  await kernel.plugin(commandApiPlugin).whenReady();
  return { kernel, root, switches, memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), rule: kernel.ctx.get('rulePack'), governance: kernel.ctx.get('governance'), graph: kernel.ctx.get('gamGraph'), command: kernel.ctx.get(COMMAND_API_SERVICE) };
}
function cErr(code) { return (error) => error instanceof CommandApiError && error.code === code; }

test('action catalogue is complete, fresh, frozen and has the 25 UI command descriptors', async (t) => {
  const b = await boot(t);
  const actions = b.command.listActions();
  assert.equal(actions.length, 25);
  assert.deepEqual(actions.map((a) => a.action), ['memory.promote','memory.approve-batch','memory.reject','memory.retire','experience.verify','experience.activate','experience.retire','experience.weaken','experience.supersede','experience.addSource','experience.attachEvidence','experience.recordOutcome','skill.draft','skill.import','skill.activate','skill.deprecate','skill.retire','skill.restore','skill.revise','rule.activate','rule.retire','rule.capture','controls.setEnabled','controls.clearOverride','skill.reviewBatch']);
  const reviewBatch = actions.find((a) => a.action === 'skill.reviewBatch');
  assert.deepEqual([reviewBatch.group, reviewBatch.uiSwitch, reviewBatch.required], ['skill-manager', 'ui.skill-manager', ['decision', 'items', 'reviewer']]);
  assert.deepEqual(new Set(actions.map((a) => a.group)), new Set(['inbox','skill-manager','controls']));
  for (const a of actions) { assert.equal(Object.isFrozen(a), true); assert.equal(Object.isFrozen(a.required), true); assert.ok(Array.isArray(a.required)); assert.ok(a.uiSwitch.startsWith('ui.')); }
  const again = b.command.listActions(); assert.notEqual(again, actions); assert.deepEqual(again, actions);
  assert.throws(() => actions[0].required.push('bogus'), TypeError);
});

test('M7 rule review commands delegate to the real Rule Pack: activation needs a reviewer and records review, retirement follows draft lifecycle', async (t) => {
  const b = await boot(t);
  const draft = b.rule.capture({ title: '回答格式', text: '用户明确要求：所有回答先给结论。', recall: { positions: ['task-before'], text: '回答前检查格式规则' } });
  assert.equal(draft.state, 'draft');
  const digest = ruleConfirmationDigest({ typeId: draft.typeId, schemaVersion: draft.schemaVersion, data: draft.data });
  assert.throws(() => b.command.execute('rule.activate', { nodeId: draft.id, expectedRevision: draft.revision }), cErr('COMMAND_INVALID'));
  assert.throws(() => b.command.execute('rule.activate', { nodeId: draft.id, expectedRevision: draft.revision, reviewer: '   ', confirmationDigest: digest }, { actor: 'ui:inbox' }), (error) => !(error instanceof CommandApiError) && error.code === 'RULE_REVIEW_REQUIRED');
  assert.equal(b.rule.get(draft.id).state, 'draft');
  const active = b.command.execute('rule.activate', { nodeId: draft.id, expectedRevision: draft.revision, reviewer: 'alice', note: 'policy approved', confirmationDigest: digest }, { actor: 'ui:inbox', reason: 'ui:rule.activate' });
  assert.equal(active.state, 'active');
  assert.equal(b.rule.get(draft.id).state, 'active');
  assert.equal(b.governance.listReviews({ nodeId: draft.id })[0].reviewer, 'alice');
  assert.equal(b.governance.listReviews({ nodeId: draft.id })[0].decision, 'approve');
  assert.equal(JSON.parse(b.governance.listReviews({ nodeId: draft.id })[0].note).confirmedVia, 'ui:inbox');
  const second = b.rule.capture({ title: '临时规则', text: '用户明确要求：不要在回复中使用表情符号。' });
  const retired = b.command.execute('rule.retire', { nodeId: second.id, expectedRevision: second.revision, reason: 'ui-retire-rule' });
  assert.equal(retired.state, 'retired');
  assert.equal(b.rule.get(second.id).state, 'retired');
  assert.equal(b.graph.listRevisions(second.id).at(-1).reason, 'ui-retire-rule');
  assert.throws(() => b.command.execute('rule.retire', { nodeId: second.id, expectedRevision: b.rule.get(second.id).revision }), (error) => !(error instanceof CommandApiError) && error.code === 'RULE_STATE_INVALID');
});

test('memory and experience inbox actions delegate to the real packs and preserve review/evidence rules', async (t) => {
  const b = await boot(t);
  const m1 = b.memory.capture({ text: 'promote this memory', title: 'promote me' });
  b.command.execute('memory.promote', { nodeId: m1.id, expectedRevision: 1, reviewer: 'alice' });
  assert.equal(b.memory.get(m1.id).state, 'active');
  const m2 = b.memory.capture({ text: 'reject this memory' });
  b.command.execute('memory.reject', { nodeId: m2.id, expectedRevision: 1, reviewer: 'bob' });
  assert.equal(b.memory.get(m2.id).state, 'rejected');
  const m3 = b.memory.capture({ text: 'retire this memory' });
  b.command.execute('memory.retire', { nodeId: m3.id, expectedRevision: 1 });
  assert.equal(b.memory.get(m3.id).state, 'retired');

  const lesson = b.experience.capture({ text: 'experience verify needs evidence', conditions: ['windows'], tags: ['test'] });
  assert.throws(() => b.command.execute('experience.verify', { nodeId: lesson.id, expectedRevision: 1 }), (e) => !(e instanceof CommandApiError));
  const sa = b.command.execute('experience.addSource', { kind: 'conversation', uri: 'session://cmd-a' });
  const sb = b.command.execute('experience.addSource', { kind: 'doc', uri: 'session://cmd-b', title: 'Investigation notes' });
  assert.equal(b.governance.getSource(sa.id).uri, 'session://cmd-a'); assert.equal(b.governance.getSource(sb.id).title, 'Investigation notes');
  const ev1 = b.command.execute('experience.attachEvidence', { nodeId: lesson.id, sourceId: sa.id, excerpt: 'first run' });
  const ev2 = b.command.execute('experience.attachEvidence', { nodeId: lesson.id, sourceId: sb.id, stance: 'supports' });
  assert.equal(ev1.nodeId, lesson.id); assert.equal(ev2.sourceId, sb.id);
  const outcome = b.command.execute('experience.recordOutcome', { nodeId: lesson.id, outcome: 'helped', note: 'observed in use' });
  assert.equal(outcome.feedback.outcome, 'helped');
  b.command.execute('experience.verify', { nodeId: lesson.id, expectedRevision: 1 });
  const verified = b.experience.get(lesson.id); assert.equal(verified.state, 'verified');
  b.command.execute('experience.activate', { nodeId: lesson.id, expectedRevision: verified.revision });
  assert.equal(b.experience.get(lesson.id).state, 'active');
  const active = b.experience.get(lesson.id);
  b.command.execute('experience.retire', { nodeId: lesson.id, expectedRevision: active.revision });
  assert.equal(b.experience.get(lesson.id).state, 'retired');
});

test('skill commands cover activate/deprecate/retire/restore/revise through the skill pack', async (t) => {
  const b = await boot(t);
  const draft = b.command.execute('skill.draft', { name: 'Command Skill', description: 'v1', body: '## Steps\nOne.', tags: ['command'] });
  b.command.execute('skill.activate', { nodeId: draft.id, expectedRevision: 1, reviewer: 'carol' });
  assert.equal(b.skill.get(draft.id).state, 'active');
  b.command.execute('skill.deprecate', { nodeId: draft.id, expectedRevision: b.skill.get(draft.id).revision });
  assert.equal(b.skill.get(draft.id).state, 'deprecated');
  b.command.execute('skill.retire', { nodeId: draft.id, expectedRevision: b.skill.get(draft.id).revision });
  assert.equal(b.skill.get(draft.id).state, 'retired');
  b.command.execute('skill.restore', { nodeId: draft.id, expectedRevision: b.skill.get(draft.id).revision });
  assert.equal(b.skill.get(draft.id).state, 'draft');
  const before = b.skill.get(draft.id);
  b.command.execute('skill.revise', { nodeId: draft.id, expectedRevision: before.revision, name: 'Command Skill v2', description: 'v2', body: '## Steps\nTwo.', tags: ['command'] });
  const after = b.skill.get(draft.id); assert.equal(after.state, 'draft'); assert.equal(after.revision, before.revision + 1); assert.equal(after.data.name, 'Command Skill v2');
  // skill.reviewBatch real SkillPack flow: one context, per-item revisions, partial failure and zero review for failed items.
  const a = b.skill.draft({ name: 'Batch real A', description: 'batch a', body: '## Steps\nOne.' });
  const c = b.skill.draft({ name: 'Batch real C', description: 'batch c', body: '## Steps\nTwo.' });
  const context = { actor: 'ui:skill-manager', reason: 'ui:skill.reviewBatch' };
  const result = b.command.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'erin', items: [{ nodeId: a.id, expectedRevision: 1, revHash: a.data.revHash }, { nodeId: c.id, expectedRevision: 99, revHash: c.data.revHash }] }, context);
  assert.equal(result.ok, false); assert.equal(result.partial, true); assert.deepEqual(result.summary, { requested: 2, succeeded: 1, failed: 1 });
  assert.equal(result.results[0].ok, true); assert.equal(result.results[0].state, 'active'); assert.equal(result.results[0].reviewer, 'erin'); assert.equal(result.results[0].revision, 2);
  assert.equal(result.results[1].ok, false); assert.equal(result.results[1].code, 'SKILL_BATCH_STALE_REVISION');
  assert.equal(b.skill.get(a.id).state, 'active'); assert.equal(b.skill.get(c.id).state, 'draft');
  assert.equal(b.governance.listReviews({ nodeId: a.id }).length, 1); assert.equal(b.governance.listReviews({ nodeId: c.id }).length, 0);
  assert.equal(b.graph.listRevisions(a.id).at(-1).actor, 'ui:skill-manager'); assert.equal(b.graph.listRevisions(a.id).at(-1).reason, 'ui:skill.reviewBatch');
  const labelled = b.command.execute('skill.reviewBatch', { decision: 'label', reviewer: 'erin', tags: ['needs-rewrite'], items: [{ nodeId: c.id, expectedRevision: 1, revHash: c.data.revHash }] }, context);
  assert.equal(labelled.ok, true); assert.deepEqual(b.skill.get(c.id).data.tags, ['needs-rewrite']); assert.equal(b.skill.get(c.id).state, 'draft'); assert.equal(b.skill.get(c.id).data.revHash, c.data.revHash); assert.equal(b.governance.listReviews({ nodeId: c.id }).length, 0);
  const retired = b.command.execute('skill.reviewBatch', { decision: 'retire', reviewer: 'erin', reason: 'batch cleanup', items: [{ nodeId: a.id, expectedRevision: 2, revHash: a.data.revHash }] }, context);
  assert.equal(retired.ok, true); assert.equal(b.skill.get(a.id).state, 'retired'); assert.equal(b.graph.listRevisions(a.id).at(-1).reason, 'batch cleanup');
});

test('controls commands change the hub and gates enforce both workbench and master switches before input validation', async (t) => {
  const b = await boot(t);
  assert.equal(b.switches.isEnabled('memory.capture'), true);
  const changed = b.command.execute('controls.setEnabled', { id: 'memory.capture', enabled: false });
  assert.equal(changed.enabled, false); assert.equal(b.switches.isEnabled('memory.capture'), false);
  b.command.execute('controls.clearOverride', { id: 'memory.capture' });
  assert.equal(b.switches.isEnabled('memory.capture'), true);
  b.command.execute('controls.setEnabled', { id: 'ui.inbox', enabled: false });
  await assert.rejects(async () => b.command.execute('memory.promote', {}), cErr('COMMAND_FEATURE_DISABLED'));
  b.command.execute('controls.setEnabled', { id: 'ui.inbox', enabled: true });
  const m = b.memory.capture({ text: 'gate test memory' });
  assert.equal(b.command.execute('memory.promote', { nodeId: m.id, expectedRevision: 1, reviewer: 'rev' }).state, 'active');
  b.command.execute('controls.setEnabled', { id: 'ui.shell', enabled: false });
  await assert.rejects(async () => b.command.execute('controls.setEnabled', { id: 'ui.inbox', enabled: true }), cErr('COMMAND_FEATURE_DISABLED'));
  assert.equal(b.switches.isEnabled('ui.inbox'), false, 'master cascade');
  b.switches.setEnabled('ui.shell', true);
  assert.equal(b.switches.isEnabled('ui.inbox'), true, 'blocked command did not change the inbox override');
  assert.throws(() => b.command.execute('controls.setEnabled', { id: 'memory.capture', enabled: true, bogus: 1 }), cErr('COMMAND_INVALID'));
  b.command.execute('controls.setEnabled', { id: 'ui.controls', enabled: false });
  await assert.rejects(async () => b.command.execute('controls.clearOverride', { id: 'memory.capture' }), cErr('COMMAND_FEATURE_DISABLED'));
  b.switches.setEnabled('ui.controls', true);
  const originalGet = b.switches.get.bind(b.switches);
  b.switches.get = (id) => { if (id === 'ui.shell') throw new Error('hub outage'); return originalGet(id); };
  assert.throws(() => b.command.execute('memory.promote', { nodeId: 'any', expectedRevision: 1, reviewer: 'x' }), (e) => e.message === 'hub outage' && !(e instanceof CommandApiError));
  b.switches.get = originalGet;
});

test('unknown/canonical names, malformed input, missing required fields, getter single-read and pass-through errors', async (t) => {
  const b = await boot(t);
  for (const bad of ['nope', '__proto__', 'constructor', 'hasOwnProperty', 'Memory.promote', '', ' ']) assert.throws(() => b.command.execute(bad, {}), cErr('COMMAND_UNKNOWN'));
  for (const bad of [null, [], 'x', 1]) assert.throws(() => b.command.execute('memory.retire', bad), cErr('COMMAND_INVALID'));
  assert.throws(() => b.command.execute('memory.promote', { nodeId: 'x', expectedRevision: 1 }), cErr('COMMAND_INVALID'));
  assert.throws(() => new CommandApi({}), cErr('COMMAND_INVALID'));
  for (const bad of [null, [], 'true', 0, undefined]) assert.throws(() => b.command.execute('controls.setEnabled', { id: 'memory.capture', enabled: bad }), cErr('COMMAND_INVALID'));
  const m = b.memory.capture({ text: 'getter command memory' });
  let reads = 0;
  const input = { nodeId: m.id, expectedRevision: 1, reviewer: 'getter-test' };
  const getters = {};
  for (const key of Object.keys(input)) Object.defineProperty(getters, key, { enumerable: true, get() { reads += 1; return input[key]; } });
  b.command.execute('memory.promote', getters);
  assert.equal(reads, 3);
  assert.equal(input.reviewer, 'getter-test', 'input not modified');
  const m2 = b.memory.capture({ text: 'domain validation memory' });
  assert.throws(() => b.command.execute('memory.retire', { nodeId: m2.id, expectedRevision: 1, bogus: 1 }), (e) => !(e instanceof CommandApiError) && e.code === 'MEMORY_INVALID');
  assert.throws(() => b.command.execute('memory.promote', { nodeId: m2.id, expectedRevision: 1, reviewer: '   ' }), (e) => !(e instanceof CommandApiError));
});
