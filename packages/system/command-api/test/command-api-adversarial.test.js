// plan: K7c adversarial tests for engram-command-api (packages/system/command-api).
// Contract: docs/plans/2026-12-23-k7c-command-api.md + packages/system/command-api/README.md.
// Two stacks: the real kernel stack (stateful transitions, audit/DELTA checks, UI switches registered by
// registerUiDefinition) and a recording stub stack (packs + hub) for per-action matrices: 20 actions x
// required fields x UI switches x getter snapshots x error identity.
// [DEFECT] marks a confirmed contract gap; [REGRESSION] pins a confirmed gap that was fixed.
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
import { CommandApi, CommandApiError, commandApiPlugin, COMMAND_API_SERVICE } from '../src/index.js';
import { ruleConfirmationDigest } from 'engram-contracts';

const PACK_METHODS = Object.freeze({
  memory: ['promote', 'approveBatch', 'reject', 'retire'],
  experience: ['verify', 'activate', 'retire', 'weaken', 'supersede', 'addSource', 'attachEvidence', 'recordOutcome'],
  skill: ['draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise'],
  rule: ['capture', 'activate', 'retire'],
});
const PACK_KEYS = Object.freeze({ memory: 'memoryPack', experience: 'experiencePack', skill: 'skillPack', rule: 'rulePack' });
const UI_SWITCH_IDS = ['ui.shell', 'ui.inbox', 'ui.skill-manager', 'ui.controls'];
const REQUIRED_VALUES = Object.freeze({ nodeId: 'node-1', expectedRevision: 7, reviewer: 'alice', confirmationDigest: 'a'.repeat(64), id: 'memory.capture', enabled: true, name: 'skill-name', description: 'skill description', body: 'skill body', filename: 'import.md', contentBase64: 'aGVsbG8=', kind: 'manual', sourceId: 'source-1', outcome: 'helped', title: 'rule title', text: 'rule text', recall: { positions: ['task-before'], text: 'recall text' }, byNodeId: 'node-2', decision: 'activate', items: [{ nodeId: 'node-1', expectedRevision: 7, revHash: 'c'.repeat(64) }] });
const EXPECTED_ACTIONS = Object.freeze([
  { action: 'memory.promote', title: 'Promote memory', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision', 'reviewer'] },
  { action: 'memory.approve-batch', title: 'Approve memories in batch', group: 'inbox', uiSwitch: 'ui.inbox', required: ['items', 'reviewer'] },
  { action: 'memory.reject', title: 'Reject memory', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision', 'reviewer'] },
  { action: 'memory.retire', title: 'Retire memory', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision'] },
  { action: 'experience.verify', title: 'Verify experience', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision'] },
  { action: 'experience.activate', title: 'Activate experience', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision'] },
  { action: 'experience.retire', title: 'Retire experience', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision'] },
  { action: 'experience.weaken', title: 'Weaken experience', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision'] },
  { action: 'experience.supersede', title: 'Supersede experience', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision', 'byNodeId'] },
  { action: 'experience.addSource', title: 'Add evidence source', group: 'inbox', uiSwitch: 'ui.inbox', required: ['kind'] },
  { action: 'experience.attachEvidence', title: 'Attach experience evidence', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'sourceId'] },
  { action: 'experience.recordOutcome', title: 'Record experience outcome', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'outcome'] },
  { action: 'skill.draft', title: 'Draft new skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['name', 'description', 'body'] },
  { action: 'skill.import', title: 'Import SKILL.md as draft', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['filename', 'contentBase64'] },
  { action: 'skill.activate', title: 'Activate skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['nodeId', 'expectedRevision', 'reviewer'] },
  { action: 'skill.deprecate', title: 'Deprecate skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['nodeId', 'expectedRevision'] },
  { action: 'skill.retire', title: 'Retire skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['nodeId', 'expectedRevision'] },
  { action: 'skill.restore', title: 'Restore skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['nodeId', 'expectedRevision'] },
  { action: 'skill.revise', title: 'Revise skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['nodeId', 'expectedRevision'] },
  { action: 'rule.activate', title: 'Activate rule', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision', 'reviewer', 'confirmationDigest'] },
  { action: 'rule.retire', title: 'Retire rule', group: 'inbox', uiSwitch: 'ui.inbox', required: ['nodeId', 'expectedRevision'] },
  { action: 'rule.capture', title: 'Capture rule draft', group: 'inbox', uiSwitch: 'ui.inbox', required: ['title', 'text', 'recall'] },
  { action: 'controls.setEnabled', title: 'Set feature switch', group: 'controls', uiSwitch: 'ui.controls', required: ['id', 'enabled'] },
  { action: 'controls.clearOverride', title: 'Clear feature override', group: 'controls', uiSwitch: 'ui.controls', required: ['id'] },
  { action: 'skill.reviewBatch', title: 'Review skills in batch', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['decision', 'items', 'reviewer'] },
]);
// The generic one-call-per-action matrices below cover the 22 non-skill-batch actions; skill.reviewBatch has its own matrices in this file and in m72-b2-skill-review-batch.test.js.
const NON_BATCH_ACTIONS = Object.freeze(EXPECTED_ACTIONS.filter((definition) => definition.action !== 'skill.reviewBatch'));

const cErr = (code) => (error) => error instanceof CommandApiError && error.code === code;
const RULE_TRUSTED_CONTEXT = Object.freeze({ actor: 'ui:inbox' });
const BATCH_TRUSTED_CONTEXT = Object.freeze({ actor: 'ui:skill-manager', reason: 'ui:skill.reviewBatch' });
const SUPERVISION_TRUSTED_CONTEXT = Object.freeze({ actor: 'ui:inbox', reason: 'ui:experience.supervision' });
// Generic matrices exercise every action; rule.activate always needs a server-issued context.
function runCommand(api, action, input, context = undefined) {
  if (context === undefined) { if (action === 'rule.activate' || action === 'rule.capture') return api.execute(action, input, RULE_TRUSTED_CONTEXT); if (action === 'skill.reviewBatch') return api.execute(action, input, BATCH_TRUSTED_CONTEXT); if (action === 'experience.weaken' || action === 'experience.supersede') return api.execute(action, input, SUPERVISION_TRUSTED_CONTEXT); }
  return api.execute(action, input, context);
}
function validInput(definition) { const input = {}; for (const key of definition.required) input[key] = REQUIRED_VALUES[key]; return input; }

function makeSpies() {
  const calls = [];
  const spies = { calls };
  for (const [group, methods] of Object.entries(PACK_METHODS)) {
    const pack = {};
    for (const method of methods) {
      pack[method] = (input) => {
        const result = { token: group + '.' + method, input };
        calls.push({ action: group + '.' + method, input, result });
        return result;
      };
    }
    spies[PACK_KEYS[group]] = pack;
  }
  return spies;
}

// Recording feature-switch hub. registered maps id -> effective boolean; a false ui.shell cascades to ui.*;
// missingMode 'throw' behaves like the real hub (FeatureSwitchError SWITCH_UNKNOWN), 'undefined' returns undefined.
function makeHub({ registered = {}, missingMode = 'throw' } = {}) {
  const state = new Map(Object.entries(registered));
  const calls = []; const getCalls = []; const enabledCalls = [];
  const unknown = (id) => { const error = new Error('unknown feature switch: ' + id); error.name = 'FeatureSwitchError'; error.code = 'SWITCH_UNKNOWN'; return error; };
  const hub = {
    state, calls, getCalls, enabledCalls,
    get(id) { getCalls.push(id); if (!state.has(id)) { if (missingMode === 'throw') throw unknown(id); return undefined; } return { id, title: id }; },
    isEnabled(id) {
      enabledCalls.push(id);
      if (!state.has(id)) throw unknown(id);
      if (id !== 'ui.shell' && state.has('ui.shell') && state.get('ui.shell') === false) return false;
      return state.get(id) === true;
    },
    setEnabled(id, value) {
      calls.push({ op: 'setEnabled', id, value });
      if (typeof id !== 'string' || id.length === 0) throw unknown(id);
      state.set(id, value);
      const effective = id !== 'ui.shell' && state.has('ui.shell') && state.get('ui.shell') === false ? false : value;
      const result = { op: 'setEnabled', id, enabled: effective, override: value };
      calls[calls.length - 1].result = result;
      return result;
    },
    clearOverride(id) {
      calls.push({ op: 'clearOverride', id });
      if (!state.has(id)) throw unknown(id);
      state.delete(id);
      const effective = state.has('ui.shell') && state.get('ui.shell') === false ? false : true;
      const result = { op: 'clearOverride', id, enabled: effective, override: null };
      calls[calls.length - 1].result = result;
      return result;
    },
  };
  return hub;
}
function makeApi({ registered = {}, missingMode = 'throw', spies = makeSpies(), hub } = {}) {
  if (!hub) hub = makeHub({ registered: { 'memory.capture': true, ...registered }, missingMode });
  const api = new CommandApi({ memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, switches: hub });
  return { api, spies, hub, delegateCalls: () => spies.calls.length + hub.calls.length };
}
function allUiOn(overrides = {}) { return { ...Object.fromEntries(UI_SWITCH_IDS.map((id) => [id, true])), ...overrides }; }
// plain object whose every candidate key is a getter that counts reads and throws if read at all
function makeBomb() {
  const reads = { count: 0 };
  const bomb = {};
  for (const key of ['nodeId', 'expectedRevision', 'reviewer', 'id', 'enabled', 'note', 'extra']) {
    Object.defineProperty(bomb, key, { enumerable: true, get() { reads.count += 1; throw new Error('input getter read unexpectedly: ' + key); } });
  }
  return { bomb, reads };
}

async function boot(t, { ui = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7c-adv-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* already disposed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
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
  if (ui) registerUiDefinition(switches);
  await kernel.plugin(commandApiPlugin).whenReady();
  return {
    kernel, root, switches,
    memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), rule: kernel.ctx.get('rulePack'),
    governance: kernel.ctx.get('governance'), graph: kernel.ctx.get('gamGraph'), writeGate: kernel.ctx.get('writeGate'), store: kernel.ctx.get('sqliteStore'),
    command: kernel.ctx.get(COMMAND_API_SERVICE),
  };
}
const DOMAIN_TABLES = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox', 'governance_sources', 'governance_evidence', 'governance_reviews', 'governance_feedback', 'governance_runs', 'write_commands'];
const tableCounts = (store) => Object.fromEntries(DOMAIN_TABLES.map((table) => [table, store.get('SELECT count(*) AS n FROM ' + table).n]));
const deltas = (before, after) => Object.fromEntries(DOMAIN_TABLES.filter((table) => before[table] !== after[table]).map((table) => [table, after[table] - before[table]]));

test('action catalogue is exact, frozen and copied: 25 rows match the documented matrix and caller mutations never reach internals', () => {
  const { api } = makeApi();
  const actions = api.listActions();
  assert.deepEqual(actions, EXPECTED_ACTIONS);
  assert.equal(actions.length, 25);
  for (const definition of actions) {
    assert.deepEqual(Object.keys(definition).sort(), ['action', 'group', 'required', 'title', 'uiSwitch']);
    assert.equal(Object.isFrozen(definition), true, definition.action + ' descriptor frozen');
    assert.equal(Object.isFrozen(definition.required), true, definition.action + ' required frozen');
    assert.ok(Array.isArray(definition.required));
    for (const key of Object.keys(definition)) {
      const descriptor = Object.getOwnPropertyDescriptor(definition, key);
      assert.equal(descriptor.writable, false, definition.action + '.' + key + ' not writable');
      assert.equal(descriptor.configurable, false, definition.action + '.' + key + ' not configurable');
    }
    assert.throws(() => { definition.action = 'tampered'; }, TypeError);
    assert.throws(() => { delete definition.title; }, TypeError);
    assert.throws(() => { Object.defineProperty(definition, 'title', { value: 'x' }); }, TypeError);
    assert.throws(() => { definition.required[0] = 'tampered'; }, TypeError);
    assert.throws(() => { definition.required.push('extra'); }, TypeError);
    assert.throws(() => { definition.required.pop(); }, TypeError);
    assert.throws(() => { definition.required.splice(0, 1); }, TypeError);
  }
  const second = api.listActions();
  assert.notEqual(second, actions);
  assert.deepEqual(second, EXPECTED_ACTIONS);
  for (let index = 0; index < actions.length; index += 1) {
    assert.notEqual(second[index], actions[index]);
    assert.notEqual(second[index].required, actions[index].required);
  }
  // the outer array is a copy: mutating it (or its slots) never reaches the internal catalogue
  const copy = api.listActions();
  copy.pop(); copy.push({ action: 'evil' }); copy.reverse(); copy.splice(0, 3); copy[0] = null; copy.length = 1;
  copy.push({ action: 'memory.promote', required: [] });
  assert.deepEqual(api.listActions(), EXPECTED_ACTIONS);
});

test('all 25 commands reach the real packs/hub, return their result unchanged and transition real state; extra fields reach the domain', async (t) => {
  const b = await boot(t);
  // --- memory ---
  const mp = b.memory.capture({ text: 'promote through command', title: 'promote' });
  const promoted = runCommand(b.command, 'memory.promote', { nodeId: mp.id, expectedRevision: 1, reviewer: 'alice', note: 'ui-promote-note', actor: 'ui-actor', reason: 'ui-promote-reason' });
  assert.equal(promoted.id, mp.id); assert.equal(promoted.state, 'active');
  assert.equal(b.memory.get(mp.id).state, 'active');
  assert.deepEqual(promoted, b.memory.get(mp.id), 'memory.promote returns the plain node unchanged');
  const promoteReview = b.governance.listReviews({ nodeId: mp.id })[0];
  assert.equal(promoteReview.decision, 'approve'); assert.equal(promoteReview.reviewer, 'alice'); assert.equal(promoteReview.note, 'ui-promote-note');
  const promoteRevision = b.graph.listRevisions(mp.id).at(-1);
  assert.equal(promoteRevision.actor, 'ui-actor'); assert.equal(promoteRevision.reason, 'ui-promote-reason');
  const mb1 = b.memory.capture({ text: 'approve-batch through command 1' });
  const mb2 = b.memory.capture({ text: 'approve-batch through command 2' });
  const batchApproved = runCommand(b.command, 'memory.approve-batch', {
    reviewer: 'alice', note: 'ui-batch-note',
    items: [{ nodeId: mb1.id, expectedRevision: mb1.revision }, { nodeId: mb2.id, expectedRevision: mb2.revision }],
  });
  assert.equal(batchApproved.ok, true); assert.equal(batchApproved.partial, false);
  assert.equal(batchApproved.action, 'memory.approve-batch'); assert.equal(batchApproved.reviewer, 'alice');
  assert.deepEqual(batchApproved.summary, { requested: 2, approved: 2, alreadyProcessed: 0, failed: 0 });
  assert.deepEqual(batchApproved.results.map((entry) => [entry.nodeId, entry.ok, entry.status, entry.state]), [[mb1.id, true, 'approved', 'active'], [mb2.id, true, 'approved', 'active']]);
  assert.equal(b.memory.get(mb1.id).state, 'active'); assert.equal(b.memory.get(mb2.id).state, 'active');
  assert.equal(b.governance.listReviews({ nodeId: mb1.id })[0].decision, 'approve');
  assert.equal(b.governance.listReviews({ nodeId: mb1.id })[0].reviewer, 'alice');
  assert.equal(b.governance.listReviews({ nodeId: mb1.id })[0].note, 'ui-batch-note');
  const batchRepeated = runCommand(b.command, 'memory.approve-batch', {
    reviewer: 'alice', items: [{ nodeId: mb1.id, expectedRevision: mb1.revision }, { nodeId: mb2.id, expectedRevision: mb2.revision }],
  });
  assert.equal(batchRepeated.ok, true);
  assert.deepEqual(batchRepeated.summary, { requested: 2, approved: 0, alreadyProcessed: 2, failed: 0 });
  assert.equal(b.memory.get(mb1.id).revision, batchApproved.results[0].revision, 'repeat approve-batch is idempotent');
  assert.equal(b.governance.listReviews({ nodeId: mb1.id }).length, 1, 'repeat approve-batch adds no review');
  const mr = b.memory.capture({ text: 'reject through command' });
  const rejected = runCommand(b.command, 'memory.reject', { nodeId: mr.id, expectedRevision: 1, reviewer: 'bob', note: 'reject-note' });
  assert.equal(rejected.state, 'rejected'); assert.equal(b.memory.get(mr.id).state, 'rejected');
  assert.equal(b.governance.listReviews({ nodeId: mr.id })[0].decision, 'reject');
  const mt = b.memory.capture({ text: 'retire through command' });
  const retired = runCommand(b.command, 'memory.retire', { nodeId: mt.id, expectedRevision: 1, reason: 'ui-retire-reason' });
  assert.equal(retired.state, 'retired'); assert.equal(b.memory.get(mt.id).state, 'retired');
  assert.equal(b.governance.listReviews({ nodeId: mt.id }).length, 0, 'memory.retire records no review');
  assert.equal(b.graph.listRevisions(mt.id).at(-1).reason, 'ui-retire-reason');

  // --- experience: verify needs two independent supporting evidences + a real outcome ---
  const lesson = b.experience.capture({ text: 'experience verify needs evidence', conditions: ['windows'], tags: ['k7c'] });
  const sa = b.governance.addSource({ kind: 'conversation', uri: 'session://k7c-a' });
  const sb = b.governance.addSource({ kind: 'conversation', uri: 'session://k7c-b' });
  b.experience.attachEvidence({ nodeId: lesson.id, sourceId: sa.id });
  b.experience.attachEvidence({ nodeId: lesson.id, sourceId: sb.id });
  b.experience.recordOutcome({ nodeId: lesson.id, outcome: 'helped' });
  const verified = runCommand(b.command, 'experience.verify', { nodeId: lesson.id, expectedRevision: 1 });
  assert.equal(verified.state, 'verified'); assert.equal(b.experience.get(lesson.id).state, 'verified');
  const activated = runCommand(b.command, 'experience.activate', { nodeId: lesson.id, expectedRevision: verified.revision });
  assert.equal(activated.state, 'active'); assert.equal(b.experience.get(lesson.id).state, 'active');
  const expRetired = runCommand(b.command, 'experience.retire', { nodeId: lesson.id, expectedRevision: activated.revision });
  assert.equal(expRetired.state, 'retired'); assert.equal(b.experience.get(lesson.id).state, 'retired');

  // --- skill: activate/deprecate/retire/restore on one node, revise on another ---
  const sk = b.skill.draft({ name: 'Command Skill', description: 'v1', body: '## Steps\nOne.', tags: ['k7c'] });
  const skActive = runCommand(b.command, 'skill.activate', { nodeId: sk.id, expectedRevision: 1, reviewer: 'carol' });
  assert.equal(skActive.state, 'active'); assert.equal(b.skill.get(sk.id).state, 'active');
  assert.equal(b.governance.listReviews({ nodeId: sk.id })[0].reviewer, 'carol');
  let cur = b.skill.get(sk.id);
  const skDeprecated = runCommand(b.command, 'skill.deprecate', { nodeId: sk.id, expectedRevision: cur.revision });
  assert.equal(skDeprecated.state, 'deprecated');
  cur = b.skill.get(sk.id);
  const skRetired = runCommand(b.command, 'skill.retire', { nodeId: sk.id, expectedRevision: cur.revision });
  assert.equal(skRetired.state, 'retired');
  cur = b.skill.get(sk.id);
  const skRestored = runCommand(b.command, 'skill.restore', { nodeId: sk.id, expectedRevision: cur.revision });
  assert.equal(skRestored.state, 'draft'); assert.equal(b.skill.get(sk.id).state, 'draft');
  const sk2 = b.skill.draft({ name: 'Revise Skill', description: 'v1', body: '## Steps\nOne.', tags: ['k7c'] });
  const revised = runCommand(b.command, 'skill.revise', { nodeId: sk2.id, expectedRevision: 1, name: 'Revise Skill v2', description: 'v2', body: '## Steps\nTwo.', tags: ['k7c'] });
  assert.equal(revised.state, 'draft'); assert.equal(revised.revision, 2); assert.equal(revised.data.name, 'Revise Skill v2');
  assert.equal(b.skill.get(sk2.id).data.name, 'Revise Skill v2');
  const importMd = '---\nname: "Imported via command"\ndescription: "import command path"\nwhenToUse: "When importing"\ntags: ["k7c", "import"]\n---\n\nImported body.\n';
  const imported = runCommand(b.command, 'skill.import', { filename: 'imported.md', contentBase64: Buffer.from(importMd, 'utf8').toString('base64') }, { actor: 'ui:skill-manager' });
  assert.equal(imported.node.state, 'draft'); assert.equal(imported.node.data.name, 'Imported via command'); assert.deepEqual(imported.warnings, []);
  assert.equal(b.skill.get(imported.node.id).state, 'draft'); assert.equal(b.skill.history(imported.node.id)[0].actor, 'skill-import');

  // --- skill.reviewBatch: per-item binding through the real SkillPack static gate, partial failure is honest ---
  const batchA = b.skill.draft({ name: 'Adversarial Batch A', description: 'batch a', body: '## Steps\nOne.' });
  const batchB = b.skill.draft({ name: 'Adversarial Batch B', description: 'batch b', body: '## Steps\nTwo.' });
  const batchOutcome = runCommand(b.command, 'skill.reviewBatch', { decision: 'activate', reviewer: 'frank', items: [{ nodeId: batchA.id, expectedRevision: 1, revHash: batchA.data.revHash }, { nodeId: batchB.id, expectedRevision: 1, revHash: 'd'.repeat(64) }] }, { actor: 'ui:skill-manager', reason: 'ui:skill.reviewBatch' });
  assert.equal(batchOutcome.ok, false); assert.equal(batchOutcome.partial, true); assert.deepEqual(batchOutcome.summary, { requested: 2, succeeded: 1, failed: 1 });
  assert.equal(batchOutcome.results[0].ok, true); assert.equal(batchOutcome.results[0].state, 'active'); assert.equal(batchOutcome.results[0].revision, 2);
  assert.equal(batchOutcome.results[1].ok, false); assert.equal(batchOutcome.results[1].code, 'SKILL_BATCH_REVHASH_MISMATCH');
  assert.equal(b.skill.get(batchA.id).state, 'active'); assert.equal(b.skill.get(batchB.id).state, 'draft');
  assert.equal(b.governance.listReviews({ nodeId: batchA.id }).length, 1); assert.equal(b.governance.listReviews({ nodeId: batchB.id }).length, 0);
  assert.equal(b.graph.listRevisions(batchA.id).at(-1).actor, 'ui:skill-manager'); assert.equal(b.graph.listRevisions(batchA.id).at(-1).reason, 'ui:skill.reviewBatch');

  // --- rule: activation records the human review through rule-pack; retirement uses the rule lifecycle ---
  const ruleDraft = b.rule.capture({ title: '回答格式', text: '用户明确要求：所有回答先给结论。', recall: { positions: ['task-before'], text: '回答前检查格式规则' } });
  const ruleDigest = ruleConfirmationDigest({ typeId: ruleDraft.typeId, schemaVersion: ruleDraft.schemaVersion, data: ruleDraft.data });
  const ruleActive = runCommand(b.command, 'rule.activate', { nodeId: ruleDraft.id, expectedRevision: ruleDraft.revision, reviewer: 'dana', note: 'policy approved', confirmationDigest: ruleDigest }, { actor: 'ui:inbox', reason: 'ui:rule.activate' });
  assert.equal(ruleActive.state, 'active'); assert.equal(b.rule.get(ruleDraft.id).state, 'active');
  assert.equal(b.governance.listReviews({ nodeId: ruleDraft.id })[0].reviewer, 'dana');
  assert.equal(b.governance.listReviews({ nodeId: ruleDraft.id })[0].decision, 'approve');
  assert.equal(JSON.parse(b.governance.listReviews({ nodeId: ruleDraft.id })[0].note).confirmedVia, 'ui:inbox');
  const ruleDraft2 = b.rule.capture({ title: '临时规则', text: '用户明确要求：不要使用表情符号。' });
  const ruleRetired = runCommand(b.command, 'rule.retire', { nodeId: ruleDraft2.id, expectedRevision: ruleDraft2.revision, reason: 'ui-retire-rule' });
  assert.equal(ruleRetired.state, 'retired'); assert.equal(b.rule.get(ruleDraft2.id).state, 'retired');
  assert.equal(b.graph.listRevisions(ruleDraft2.id).at(-1).reason, 'ui-retire-rule');

  // --- controls: setEnabled / clearOverride really change the hub and return the refreshed descriptor ---
  const snapshotOf = (id) => b.switches.snapshot().find((entry) => entry.id === id);
  const disabled = runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture', enabled: false });
  assert.deepEqual(disabled, snapshotOf('memory.capture'));
  assert.equal(disabled.id, 'memory.capture'); assert.equal(disabled.owner, 'memory-pack'); assert.equal(disabled.default, true);
  assert.equal(disabled.enabled, false); assert.equal(disabled.override, false); assert.deepEqual(disabled.dependsOn, ['memory.pack']);
  assert.equal(b.switches.isEnabled('memory.capture'), false);
  assert.equal(b.memory.get(mt.id).state, 'retired', 'unrelated command did not change state');
  const cleared = runCommand(b.command, 'controls.clearOverride', { id: 'memory.capture' });
  assert.deepEqual(cleared, snapshotOf('memory.capture'));
  assert.equal(cleared.enabled, true); assert.equal(cleared.override, null);
  assert.equal(b.switches.isEnabled('memory.capture'), true);
});

test('domain preconditions keep their original error type/code/details; a disabled UI switch is not translated into a domain error', async (t) => {
  const b = await boot(t);
  const attempt = (fn) => { try { fn(); return undefined; } catch (error) { return error; } };
  const isNotCommand = (error) => error instanceof Error && !(error instanceof CommandApiError);

  const m = b.memory.capture({ text: 'm' });
  let error = attempt(() => runCommand(b.command, 'memory.promote', { nodeId: m.id, expectedRevision: 1, reviewer: '   ' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'MemoryPackError'); assert.equal(error.code, 'MEMORY_REVIEW_REQUIRED');
  error = attempt(() => runCommand(b.command, 'memory.promote', { nodeId: m.id, expectedRevision: 99, reviewer: 'ok' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'WriteGateError'); assert.equal(error.code, 'WRITE_REVISION_CONFLICT'); assert.deepEqual(error.details, { current: 1, expected: 99 });
  assert.equal(b.memory.get(m.id).state, 'candidate'); assert.equal(b.memory.get(m.id).revision, 1); assert.equal(b.governance.listReviews({ nodeId: m.id }).length, 0, 'rolled back review after revision conflict');
  b.memory.promote({ nodeId: m.id, expectedRevision: 1, reviewer: 'seed' });
  error = attempt(() => runCommand(b.command, 'memory.reject', { nodeId: m.id, expectedRevision: 2, reviewer: 'x' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'MemoryPackError'); assert.equal(error.code, 'MEMORY_STATE_INVALID');
  error = attempt(() => runCommand(b.command, 'memory.retire', { nodeId: 'missing-node', expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'MemoryPackError'); assert.equal(error.code, 'MEMORY_NODE_NOT_FOUND'); assert.deepEqual(error.details, { nodeId: 'missing-node' });
  const e0 = b.experience.capture({ text: 'lesson' });
  error = attempt(() => runCommand(b.command, 'memory.retire', { nodeId: e0.id, expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'MEMORY_WRONG_TYPE');
  error = attempt(() => runCommand(b.command, 'experience.verify', { nodeId: e0.id, expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'ExperiencePackError'); assert.equal(error.code, 'EXPERIENCE_EVIDENCE_REQUIRED'); assert.deepEqual(error.details, { independent: 0 });
  const s1 = b.governance.addSource({ kind: 'conversation', uri: 'session://k7c-c' });
  const s2 = b.governance.addSource({ kind: 'conversation', uri: 'session://k7c-d' });
  b.experience.attachEvidence({ nodeId: e0.id, sourceId: s1.id }); b.experience.attachEvidence({ nodeId: e0.id, sourceId: s2.id });
  error = attempt(() => runCommand(b.command, 'experience.verify', { nodeId: e0.id, expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'EXPERIENCE_OUTCOME_REQUIRED'); assert.deepEqual(error.details, { outcomes: 0 });
  b.experience.recordOutcome({ nodeId: e0.id, outcome: 'helped' });
  const verified = runCommand(b.command, 'experience.verify', { nodeId: e0.id, expectedRevision: 1 });
  error = attempt(() => runCommand(b.command, 'experience.verify', { nodeId: e0.id, expectedRevision: verified.revision }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'EXPERIENCE_STATE_INVALID');
  error = attempt(() => runCommand(b.command, 'experience.activate', { nodeId: e0.id, expectedRevision: verified.revision }));
  assert.equal(error, undefined, 'activate from verified must succeed');
  error = attempt(() => runCommand(b.command, 'experience.retire', { nodeId: e0.id, expectedRevision: 3 }));
  assert.equal(error, undefined, 'retire from active must succeed');
  error = attempt(() => runCommand(b.command, 'experience.retire', { nodeId: e0.id, expectedRevision: 4 }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'ExperiencePackError'); assert.equal(error.code, 'EXPERIENCE_STATE_INVALID');
  const candidate = b.experience.capture({ text: 'candidate lesson' });
  error = attempt(() => runCommand(b.command, 'experience.activate', { nodeId: candidate.id, expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'EXPERIENCE_STATE_INVALID'); assert.deepEqual(error.details, { from: 'candidate', to: 'active' });

  const sk = b.skill.draft({ name: 'Skill A', description: 'd', body: '## One' });
  error = attempt(() => runCommand(b.command, 'skill.activate', { nodeId: sk.id, expectedRevision: 1, reviewer: ' ' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'SkillPackError'); assert.equal(error.code, 'SKILL_REVIEW_REQUIRED');
  error = attempt(() => runCommand(b.command, 'skill.activate', { nodeId: sk.id, expectedRevision: 9, reviewer: 'carol' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'WriteGateError'); assert.equal(error.code, 'WRITE_REVISION_CONFLICT');
  assert.equal(b.governance.listReviews({ nodeId: sk.id }).length, 0, 'rolled back review after revision conflict');
  error = attempt(() => runCommand(b.command, 'skill.deprecate', { nodeId: sk.id, expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'SKILL_STATE_INVALID');
  error = attempt(() => runCommand(b.command, 'skill.restore', { nodeId: sk.id, expectedRevision: 1 }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'SKILL_STATE_INVALID');
  error = attempt(() => runCommand(b.command, 'skill.revise', { nodeId: sk.id, expectedRevision: 1, bogus: true }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'SKILL_INVALID');
  error = attempt(() => runCommand(b.command, 'skill.revise', { nodeId: sk.id, expectedRevision: 9, name: 'Skill A2', description: 'd', body: '## Two' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'WriteGateError'); assert.equal(error.code, 'WRITE_REVISION_CONFLICT');
  runCommand(b.command, 'skill.revise', { nodeId: sk.id, expectedRevision: 1, name: 'Skill A2', description: 'd', body: '## Two' });
  let cur = b.skill.get(sk.id);
  runCommand(b.command, 'skill.activate', { nodeId: sk.id, expectedRevision: cur.revision, reviewer: 'carol' });
  cur = b.skill.get(sk.id); runCommand(b.command, 'skill.deprecate', { nodeId: sk.id, expectedRevision: cur.revision });
  cur = b.skill.get(sk.id); runCommand(b.command, 'skill.retire', { nodeId: sk.id, expectedRevision: cur.revision });
  cur = b.skill.get(sk.id);
  error = attempt(() => runCommand(b.command, 'skill.revise', { nodeId: sk.id, expectedRevision: cur.revision, name: 'Skill A3', description: 'd', body: '## Three' }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'SKILL_STATE_INVALID'); assert.match(error.message, /restored before editing/);
  error = attempt(() => runCommand(b.command, 'skill.restore', { nodeId: sk.id, expectedRevision: cur.revision }));
  assert.equal(error, undefined, 'restore from retired succeeds');
  cur = b.skill.get(sk.id); runCommand(b.command, 'skill.retire', { nodeId: sk.id, expectedRevision: cur.revision });
  cur = b.skill.get(sk.id);
  error = attempt(() => runCommand(b.command, 'skill.retire', { nodeId: sk.id, expectedRevision: cur.revision }));
  assert.ok(isNotCommand(error)); assert.equal(error.code, 'SKILL_STATE_INVALID');

  // hub errors surface unchanged as FeatureSwitchError SWITCH_UNKNOWN, never as CommandApiError
  error = attempt(() => runCommand(b.command, 'controls.setEnabled', { id: 'no.such.switch', enabled: true }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'FeatureSwitchError'); assert.equal(error.code, 'SWITCH_UNKNOWN');
  error = attempt(() => runCommand(b.command, 'controls.clearOverride', { id: 'no.such.switch' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'FeatureSwitchError'); assert.equal(error.code, 'SWITCH_UNKNOWN');

  // domain-level switches (not UI switches) are enforced by the domain pack and passed through unchanged
  runCommand(b.command, 'controls.setEnabled', { id: 'memory.review', enabled: false });
  const mc = b.memory.capture({ text: 'candidate with memory.review off' });
  error = attempt(() => runCommand(b.command, 'memory.promote', { nodeId: mc.id, expectedRevision: 1, reviewer: 'x' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'MemoryPackError'); assert.equal(error.code, 'MEMORY_FEATURE_DISABLED'); assert.deepEqual(error.details, { switchId: 'memory.review' });
  error = attempt(() => runCommand(b.command, 'memory.approve-batch', { items: [{ nodeId: mc.id, expectedRevision: 1 }], reviewer: 'x' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'MemoryPackError'); assert.equal(error.code, 'MEMORY_FEATURE_DISABLED'); assert.deepEqual(error.details, { switchId: 'memory.review' });
  assert.equal(b.memory.get(mc.id).state, 'candidate');
  runCommand(b.command, 'controls.clearOverride', { id: 'memory.review' });
  error = attempt(() => runCommand(b.command, 'memory.approve-batch', { items: [{ nodeId: mc.id, expectedRevision: 1 }], reviewer: '   ' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'MemoryPackError'); assert.equal(error.code, 'MEMORY_REVIEW_REQUIRED');
  runCommand(b.command, 'controls.setEnabled', { id: 'skill.activate', enabled: false });
  const skb = b.skill.draft({ name: 'Skill B', description: 'd', body: '## One' });
  error = attempt(() => runCommand(b.command, 'skill.activate', { nodeId: skb.id, expectedRevision: 1, reviewer: 'x' }));
  assert.ok(isNotCommand(error)); assert.equal(error.name, 'SkillPackError'); assert.equal(error.code, 'SKILL_FEATURE_DISABLED'); assert.deepEqual(error.details, { switchId: 'skill.activate' });
  runCommand(b.command, 'controls.clearOverride', { id: 'skill.activate' });
});

test('required-field matrix over the 22 non-skill-batch actions plus explicit skill.reviewBatch required fields: every required field is an own, defined field, checked before any delegate call', () => {
  const { api, spies, hub, delegateCalls } = makeApi({ missingMode: 'undefined' });
  for (const definition of NON_BATCH_ACTIONS) {
    const base = validInput(definition);
    assert.deepEqual(Object.keys(base).sort(), [...definition.required].sort());
    for (const field of definition.required) {
      const missing = { ...base }; delete missing[field];
      const before = delegateCalls();
      let error = null; try { runCommand(api, definition.action, missing); } catch (caught) { error = caught; }
      assert.ok(error instanceof CommandApiError, definition.action + ' missing ' + field + ' is CommandApiError');
      assert.equal(error.code, 'COMMAND_INVALID'); assert.equal(error.message, 'missing required field: ' + field);
      assert.deepEqual(error.details, { action: definition.action });
      assert.equal(delegateCalls(), before, definition.action + ' missing ' + field + ' never calls a delegate');
      const undefinedField = { ...base, [field]: undefined };
      error = null; try { runCommand(api, definition.action, undefinedField); } catch (caught) { error = caught; }
      assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_INVALID', definition.action + ' undefined ' + field);
      assert.equal(error.message, 'missing required field: ' + field);
      assert.equal(delegateCalls(), before, definition.action + ' undefined ' + field + ' never calls a delegate');
    }
    const before = delegateCalls();
    const result = runCommand(api, definition.action, base);
    assert.equal(delegateCalls(), before + 1, definition.action + ' full input delegates once');
    if (definition.action.startsWith('controls.')) assert.equal(result, hub.calls.at(-1).result);
    else assert.equal(result, spies.calls.at(-1).result);
    // omitted input defaults to {} and reports the first required field
    let error = null; try { runCommand(api, definition.action); } catch (caught) { error = caught; }
    assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_INVALID');
    assert.equal(error.message, 'missing required field: ' + definition.required[0]);
    assert.equal(delegateCalls(), before + 1);
  }
  // non-plain inputs are rejected for every action, before any delegate call
  class NotPlain { constructor() { Object.assign(this, validInput(EXPECTED_ACTIONS[0])); } }
  const badInputs = [null, [], 'text', 1, true, Symbol('x'), () => ({}), new Date(), /re/, new Map(), new Set(), new NotPlain(), Object.create({ nodeId: 'x' })];
  for (const definition of NON_BATCH_ACTIONS) {
    const before = delegateCalls();
    for (const bad of badInputs) assert.throws(() => runCommand(api, definition.action, bad), cErr('COMMAND_INVALID'), definition.action + ' non-plain input');
    assert.equal(delegateCalls(), before, definition.action + ' non-plain inputs never delegate');
    // null-prototype plain objects are accepted and snapshotted into a normal object
    const nullProto = Object.assign(Object.create(null), validInput(definition));
    const beforeNull = delegateCalls();
    const result = runCommand(api, definition.action, nullProto);
    assert.equal(delegateCalls(), beforeNull + 1, definition.action + ' null-prototype input delegates');
    if (definition.action.startsWith('controls.')) assert.equal(result, hub.calls.at(-1).result); else assert.equal(result, spies.calls.at(-1).result);
  }
});

test('input getters are read exactly once per own enumerable field (required and extra) and the delegate receives the first-read snapshot, not the input', () => {
  const { api, spies, hub } = makeApi({ registered: { 'memory.capture#1': true }, missingMode: 'undefined' });
  const makeGetterInput = (keys) => {
    const reads = Object.fromEntries(keys.map((key) => [key, 0]));
    const getters = {}; const input = {}; const expected = {};
    for (const key of keys) {
      const value = REQUIRED_VALUES[key];
      getters[key] = function getter() { reads[key] += 1; if (key === 'enabled') return value; return value + '#' + reads[key]; };
      Object.defineProperty(input, key, { enumerable: true, configurable: true, get: getters[key] });
      expected[key] = key === 'enabled' ? true : value + '#1';
    }
    return { input, reads, getters, expected };
  };
  for (const definition of NON_BATCH_ACTIONS) {
    const isControls = definition.action.startsWith('controls.');
    const strictExtra = isControls || definition.action === 'skill.import';
    const withExtraKeys = [...definition.required, 'extraField'];
    const extra = makeGetterInput(withExtraKeys);
    if (strictExtra) {
      // controls and skill.import are strict: the extra own field is still read exactly once while snapshotting, then rejected before any hub/pack call
      const before = spies.calls.length + hub.calls.length;
      let error = null; try { runCommand(api, definition.action, extra.input); } catch (caught) { error = caught; }
      assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_INVALID', definition.action + ' extra getter field rejected');
      assert.equal(error.message, 'unknown field: extraField');
      for (const key of withExtraKeys) assert.equal(extra.reads[key], 1, definition.action + ' reads ' + key + ' exactly once');
      assert.equal(spies.calls.length + hub.calls.length, before, definition.action + ' extra field never delegates');
      assert.deepEqual(Object.keys(extra.input), withExtraKeys);
      for (const key of withExtraKeys) { assert.equal(Object.getOwnPropertyDescriptor(extra.input, key).get, extra.getters[key]); assert.equal(extra.reads[key], 1); }
    } else {
      // 12 domain actions: every getter (required and extra) is read once; the first-read snapshot goes to the pack
      const before = spies.calls.length + hub.calls.length;
      const result = runCommand(api, definition.action, extra.input);
      assert.equal(spies.calls.length + hub.calls.length, before + 1, definition.action + ' delegates exactly once');
      for (const key of withExtraKeys) assert.equal(extra.reads[key], 1, definition.action + ' reads ' + key + ' exactly once');
      const call = spies.calls.at(-1);
      assert.equal(result, call.result, definition.action + ' returns the pack result identity');
      assert.notEqual(call.input, extra.input, definition.action + ' delegate input is a copy');
      assert.equal(Object.getPrototypeOf(call.input), Object.prototype);
      const trustedFields = definition.action === 'rule.activate' ? { actor: 'ui:inbox', reason: 'ui:rule.activate' } : (definition.action === 'rule.capture' ? { actor: 'ui:inbox', reason: 'ui:rule.capture' } : ((definition.action === 'experience.weaken' || definition.action === 'experience.supersede') ? { actor: 'ui:inbox', reason: 'ui:experience.supervision' } : {}));
      assert.deepEqual(call.input, { ...extra.expected, ...trustedFields }, definition.action + ' delegate sees first-read values for every field');
      assert.deepEqual(Object.keys(call.input).sort(), [...withExtraKeys, ...Object.keys(trustedFields)].sort(), definition.action + ' extra field is preserved');
      assert.deepEqual(Object.keys(extra.input), withExtraKeys);
      for (const key of withExtraKeys) { assert.equal(Object.getOwnPropertyDescriptor(extra.input, key).get, extra.getters[key]); assert.equal(extra.reads[key], 1); }
      assert.equal(Object.getPrototypeOf(extra.input), Object.prototype);
    }
    // required-only getter input succeeds for every action and the delegate sees the first-read snapshot
    const plain = makeGetterInput([...definition.required]);
    const before = spies.calls.length + hub.calls.length;
    const result = runCommand(api, definition.action, plain.input);
    assert.equal(spies.calls.length + hub.calls.length, before + 1, definition.action + ' required-only getters delegate once');
    for (const key of definition.required) assert.equal(plain.reads[key], 1, definition.action + ' required getter ' + key + ' read exactly once');
    if (isControls) {
      const call = hub.calls.at(-1);
      assert.equal(result, call.result, definition.action + ' returns the hub result identity');
      if (definition.action === 'controls.setEnabled') { assert.equal(call.id, plain.expected.id); assert.equal(call.value, true); }
      else assert.equal(call.id, plain.expected.id);
    } else {
      const call = spies.calls.at(-1);
      assert.equal(result, call.result, definition.action + ' returns the pack result identity');
      assert.notEqual(call.input, plain.input);
      const trustedFields = definition.action === 'rule.activate' ? { actor: 'ui:inbox', reason: 'ui:rule.activate' } : (definition.action === 'rule.capture' ? { actor: 'ui:inbox', reason: 'ui:rule.capture' } : ((definition.action === 'experience.weaken' || definition.action === 'experience.supersede') ? { actor: 'ui:inbox', reason: 'ui:experience.supervision' } : {}));
      assert.deepEqual(call.input, { ...plain.expected, ...trustedFields }, definition.action + ' delegate sees first-read values');
    }
    assert.deepEqual(Object.keys(plain.input), [...definition.required]);
    for (const key of definition.required) { assert.equal(Object.getOwnPropertyDescriptor(plain.input, key).get, plain.getters[key]); assert.equal(plain.reads[key], 1); }
  }
});

test('UI gate matrix (stub hub): master ui.shell first, then the action switch, before any input validation; unrelated or unregistered switches never block', () => {
  for (const definition of NON_BATCH_ACTIONS) {
    // all UI switches registered and on -> delegate
    let env = makeApi({ registered: allUiOn() });
    const baseline = env.delegateCalls();
    const okInput = validInput(definition);
    assert.equal(runCommand(env.api, definition.action, okInput).token !== undefined || definition.action.startsWith('controls.'), true);
    assert.equal(env.delegateCalls(), baseline + 1, definition.action + ' passes with all UI switches on');

    // own workbench switch off -> blocked, details action/switchId, no getter read, no delegate, no state change
    env = makeApi({ registered: allUiOn({ [definition.uiSwitch]: false }) });
    const stateBefore = JSON.stringify([...env.hub.state]);
    const bomb = makeBomb();
    let error = null; try { runCommand(env.api, definition.action, bomb.bomb); } catch (caught) { error = caught; }
    assert.ok(error instanceof CommandApiError, definition.action + ' own-switch-off is CommandApiError');
    assert.equal(error.code, 'COMMAND_FEATURE_DISABLED');
    assert.deepEqual(error.details, { action: definition.action, switchId: definition.uiSwitch });
    assert.equal(bomb.reads.count, 0, definition.action + ' gate runs before reading the input getter');
    assert.equal(env.delegateCalls(), 0, definition.action + ' disabled never delegates');
    assert.equal(JSON.stringify([...env.hub.state]), stateBefore);
    assert.throws(() => runCommand(env.api, definition.action, null), cErr('COMMAND_FEATURE_DISABLED'), definition.action + ' disabled wins over a null input');
    assert.equal(env.delegateCalls(), 0);

    // every other workbench switch off, own on -> still delegates
    const onlyMine = allUiOn();
    for (const id of UI_SWITCH_IDS) if (id !== 'ui.shell' && id !== definition.uiSwitch) onlyMine[id] = false;
    env = makeApi({ registered: onlyMine });
    const onlyMineBefore = env.delegateCalls();
    runCommand(env.api, definition.action, okInput);
    assert.equal(env.delegateCalls(), onlyMineBefore + 1, definition.action + ' ignores unrelated workbench switches');

    // master off blocks everything; master is reported first when both are off
    for (const own of [true, false]) {
      env = makeApi({ registered: allUiOn({ 'ui.shell': false, [definition.uiSwitch]: own }) });
      const masterBomb = makeBomb();
      error = null; try { runCommand(env.api, definition.action, masterBomb.bomb); } catch (caught) { error = caught; }
      assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_FEATURE_DISABLED', definition.action + ' master off');
      assert.deepEqual(error.details, { action: definition.action, switchId: 'ui.shell' });
      assert.equal(masterBomb.reads.count, 0);
      assert.equal(env.delegateCalls(), 0);
      assert.throws(() => runCommand(env.api, definition.action, okInput), cErr('COMMAND_FEATURE_DISABLED'));
    }

    // no UI switch registered at all -> gate passes through (pure domain/test usage)
    env = makeApi({ registered: {} });
    const unregisteredBefore = env.delegateCalls();
    runCommand(env.api, definition.action, okInput);
    assert.equal(env.delegateCalls(), unregisteredBefore + 1, definition.action + ' passes when UI switches are unregistered');
    assert.equal(env.hub.enabledCalls.length, 0, definition.action + ' does not call isEnabled for missing switches');

    // hub.get returning undefined (not throwing) for missing switches is also unregistered
    env = makeApi({ registered: {}, missingMode: 'undefined' });
    const undefinedBefore = env.delegateCalls();
    runCommand(env.api, definition.action, okInput);
    assert.equal(env.delegateCalls(), undefinedBefore + 1, definition.action + ' passes when hub.get returns undefined');
    assert.equal(env.hub.enabledCalls.length, 0);

    // partially registered: only master on -> pass; only own on -> pass; own off without master -> blocked; master off without own -> blocked
    env = makeApi({ registered: { 'ui.shell': true } });
    const shellOnlyBefore = env.delegateCalls();
    runCommand(env.api, definition.action, okInput);
    assert.equal(env.delegateCalls(), shellOnlyBefore + 1, definition.action + ' passes with only ui.shell registered');
    env = makeApi({ registered: { [definition.uiSwitch]: true } });
    const ownOnlyBefore = env.delegateCalls();
    runCommand(env.api, definition.action, okInput);
    assert.equal(env.delegateCalls(), ownOnlyBefore + 1, definition.action + ' passes with only its own switch registered');
    env = makeApi({ registered: { [definition.uiSwitch]: false } });
    error = null; try { runCommand(env.api, definition.action, makeBomb().bomb); } catch (caught) { error = caught; }
    assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_FEATURE_DISABLED');
    assert.deepEqual(error.details, { action: definition.action, switchId: definition.uiSwitch });
    assert.equal(env.delegateCalls(), 0);
    env = makeApi({ registered: { 'ui.shell': false } });
    error = null; try { runCommand(env.api, definition.action, makeBomb().bomb); } catch (caught) { error = caught; }
    assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_FEATURE_DISABLED');
    assert.deepEqual(error.details, { action: definition.action, switchId: 'ui.shell' });
    assert.equal(env.delegateCalls(), 0);
  }
  // action resolution happens before the gate: unknown / non-string names stay COMMAND_UNKNOWN with ui.shell off
  const env = makeApi({ registered: allUiOn({ 'ui.shell': false }) });
  for (const bad of ['__proto__', 'constructor', 'hasOwnProperty', 'toString', 'Memory.promote', 'memory.promote ', ' memory.promote', 'memory.promote\n', 'MEMORY.PROMOTE', '', ' ', 'nope', null, undefined, 42, {}, Symbol('x'), new String('memory.promote')]) {
    assert.throws(() => runCommand(env.api, bad, makeBomb().bomb), cErr('COMMAND_UNKNOWN'), 'unknown action ' + String(bad));
  }
  assert.equal(env.delegateCalls(), 0);
  assert.equal(env.hub.enabledCalls.length, 0, 'unknown actions never reach the gate');
});

test('real UI switches: disabled commands read no getter, call no domain code, change no state or audit rows; master off cannot be re-enabled by command; unregistered UI switches do not block', async (t) => {
  const b = await boot(t);
  const m = b.memory.capture({ text: 'gated promote' });
  const before = tableCounts(b.store);
  const off = runCommand(b.command, 'controls.setEnabled', { id: 'ui.inbox', enabled: false });
  assert.equal(off.enabled, false); assert.equal(off.override, false);
  const gated = makeBomb();
  let error = null; try { runCommand(b.command, 'memory.promote', gated.bomb); } catch (caught) { error = caught; }
  assert.ok(error instanceof CommandApiError); assert.equal(error.code, 'COMMAND_FEATURE_DISABLED');
  assert.deepEqual(error.details, { action: 'memory.promote', switchId: 'ui.inbox' });
  assert.equal(gated.reads.count, 0, 'disabled UI gate reads no input getter');
  assert.throws(() => runCommand(b.command, 'memory.promote', validInput(EXPECTED_ACTIONS[0])), cErr('COMMAND_FEATURE_DISABLED'));
  assert.throws(() => runCommand(b.command, 'memory.promote', {}), cErr('COMMAND_FEATURE_DISABLED'));
  assert.throws(() => runCommand(b.command, 'experience.verify', {}), cErr('COMMAND_FEATURE_DISABLED'));
  assert.deepEqual(tableCounts(b.store), before, 'blocked command wrote no rows');
  assert.equal(b.memory.get(m.id).state, 'candidate'); assert.equal(b.memory.get(m.id).revision, 1);
  assert.equal(b.governance.listReviews({ nodeId: m.id }).length, 0);
  // re-enable inbox, promote works; other groups stay independent
  const on = runCommand(b.command, 'controls.setEnabled', { id: 'ui.inbox', enabled: true });
  assert.equal(on.enabled, true); assert.equal(on.override, true);
  assert.equal(runCommand(b.command, 'memory.promote', { nodeId: m.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');

  runCommand(b.command, 'controls.setEnabled', { id: 'ui.skill-manager', enabled: false });
  assert.throws(() => runCommand(b.command, 'skill.activate', { nodeId: 'x', expectedRevision: 1, reviewer: 'r' }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_FEATURE_DISABLED' && e.details.switchId === 'ui.skill-manager');
  const m2 = b.memory.capture({ text: 'inbox still works while skill-manager is off' });
  assert.equal(runCommand(b.command, 'memory.promote', { nodeId: m2.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');
  runCommand(b.command, 'controls.clearOverride', { id: 'ui.skill-manager' });
  assert.equal(b.switches.isEnabled('ui.skill-manager'), true);

  // ui.controls off hides its own command gate; other groups remain usable; host/hub restores it
  const controlsOff = runCommand(b.command, 'controls.setEnabled', { id: 'ui.controls', enabled: false });
  assert.equal(controlsOff.enabled, false);
  assert.throws(() => runCommand(b.command, 'controls.setEnabled', { id: 'ui.controls', enabled: true }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_FEATURE_DISABLED' && e.details.switchId === 'ui.controls');
  assert.throws(() => runCommand(b.command, 'controls.clearOverride', { id: 'memory.capture' }), cErr('COMMAND_FEATURE_DISABLED'));
  assert.equal(b.switches.isEnabled('ui.controls'), false);
  const m3 = b.memory.capture({ text: 'inbox still works while ui.controls is off' });
  assert.equal(runCommand(b.command, 'memory.promote', { nodeId: m3.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');
  b.switches.setEnabled('ui.controls', true);
  assert.equal(runCommand(b.command, 'controls.clearOverride', { id: 'memory.capture' }).override, null);

  // master off: every one of the 22 non-skill-batch commands is blocked at ui.shell, even with valid input
  const masterOff = runCommand(b.command, 'controls.setEnabled', { id: 'ui.shell', enabled: false });
  assert.equal(masterOff.enabled, false); assert.equal(masterOff.override, false);
  assert.equal(b.switches.isEnabled('ui.inbox'), false, 'ui.inbox cascades off with ui.shell');
  const masterBefore = tableCounts(b.store);
  for (const definition of b.command.listActions()) {
    const reads = makeBomb();
    error = null; try { runCommand(b.command, definition.action, reads.bomb); } catch (caught) { error = caught; }
    assert.ok(error instanceof CommandApiError, definition.action + ' master off'); assert.equal(error.code, 'COMMAND_FEATURE_DISABLED');
    assert.deepEqual(error.details, { action: definition.action, switchId: 'ui.shell' });
    assert.equal(reads.reads.count, 0, definition.action + ' master gate reads no input getter');
  }
  assert.deepEqual(tableCounts(b.store), masterBefore, 'master-off commands wrote no rows');
  // master off cannot be undone through the command surface
  error = null; try { runCommand(b.command, 'controls.setEnabled', { id: 'ui.shell', enabled: true }); } catch (caught) { error = caught; }
  assert.ok(error instanceof CommandApiError); assert.equal(error.code, 'COMMAND_FEATURE_DISABLED'); assert.equal(error.details.switchId, 'ui.shell');
  assert.equal(b.switches.isEnabled('ui.shell'), false);
  assert.equal(b.switches.snapshot().find((entry) => entry.id === 'ui.shell').override, false);
  // the documented host/hub channel re-enables master and commands work again
  b.switches.setEnabled('ui.shell', true);
  assert.equal(b.switches.isEnabled('ui.shell'), true); assert.equal(b.switches.isEnabled('ui.inbox'), true);
  const m4 = b.memory.capture({ text: 'after master restored' });
  assert.equal(runCommand(b.command, 'memory.promote', { nodeId: m4.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');

  // fresh boot without registerUiDefinition: UI switches are unregistered, so no UI gate blocks any command
  const bare = await boot(t, { ui: false });
  assert.equal(bare.switches.snapshot().some((entry) => entry.id.startsWith('ui.')), false);
  for (const definition of bare.command.listActions()) assert.throws(() => runCommand(bare.command, definition.action, {}), cErr('COMMAND_INVALID'), definition.action + ' unregistered UI switch passes the gate and reaches input validation');
  const bm = bare.memory.capture({ text: 'bare promote' });
  assert.equal(runCommand(bare.command, 'memory.promote', { nodeId: bm.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');
  assert.equal(runCommand(bare.command, 'controls.setEnabled', { id: 'memory.capture', enabled: false }).enabled, false);
  error = null; try { runCommand(bare.command, 'controls.setEnabled', { id: 'ui.inbox', enabled: true }); } catch (caught) { error = caught; }
  assert.ok(error instanceof Error && !(error instanceof CommandApiError)); assert.equal(error.name, 'FeatureSwitchError'); assert.equal(error.code, 'SWITCH_UNKNOWN');
});

test('controls return refreshed descriptors, really change the hub (override semantics and dependency cascade) and reject invalid id/enabled types without side effects', async (t) => {
  const b = await boot(t);
  const snapshot = (id) => b.switches.snapshot().find((entry) => entry.id === id);
  const before = JSON.stringify(b.switches.snapshot());
  assert.equal(b.switches.isEnabled('memory.capture'), true);

  const off = runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture', enabled: false });
  assert.deepEqual(off, snapshot('memory.capture'));
  assert.deepEqual(Object.keys(off).sort(), ['default', 'dependsOn', 'effect', 'enabled', 'group', 'id', 'override', 'owner', 'title']);
  assert.equal(off.enabled, false); assert.equal(off.override, false); assert.equal(off.default, true);
  assert.equal(b.switches.isEnabled('memory.capture'), false);
  // an explicit true override is distinct from clearing the override
  const explicitOn = runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture', enabled: true });
  assert.equal(explicitOn.override, true); assert.equal(explicitOn.enabled, true);
  const cleared = runCommand(b.command, 'controls.clearOverride', { id: 'memory.capture' });
  assert.equal(cleared.override, null); assert.equal(cleared.enabled, true); assert.deepEqual(cleared, snapshot('memory.capture'));
  assert.equal(JSON.stringify(b.switches.snapshot()), before, 'clearOverride restored the original hub snapshot');
  // dependency cascade: memory.capture's effective value follows memory.pack; the returned descriptor is refreshed
  runCommand(b.command, 'controls.setEnabled', { id: 'memory.pack', enabled: false });
  assert.equal(b.switches.isEnabled('memory.capture'), false);
  const cascade = runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture', enabled: true });
  assert.equal(cascade.override, true); assert.equal(cascade.enabled, false, 'descriptor reports effective enabled=false under a disabled dependency');
  const clearedUnderCascade = runCommand(b.command, 'controls.clearOverride', { id: 'memory.capture' });
  assert.equal(clearedUnderCascade.override, null); assert.equal(clearedUnderCascade.enabled, false);
  const packOn = runCommand(b.command, 'controls.clearOverride', { id: 'memory.pack' });
  assert.equal(packOn.enabled, true); assert.equal(b.switches.isEnabled('memory.capture'), true);

  // invalid id types/values -> CommandApiError COMMAND_INVALID, hub untouched
  const quiet = JSON.stringify(b.switches.snapshot());
  for (const badId of [null, '', '   ', 42, true, {}, [], ['memory.capture']]) {
    for (const action of ['controls.setEnabled', 'controls.clearOverride']) {
      const input = { id: badId }; if (action === 'controls.setEnabled') input.enabled = true;
      assert.throws(() => runCommand(b.command, action, input), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID', action + ' invalid id ' + String(badId));
    }
  }
  assert.throws(() => runCommand(b.command, 'controls.setEnabled', { enabled: true }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.message === 'missing required field: id');
  assert.throws(() => runCommand(b.command, 'controls.clearOverride', {}), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.message === 'missing required field: id');
  assert.throws(() => runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture' }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.message === 'missing required field: enabled');
  for (const badEnabled of [null, 0, 1, 'true', 'false', '', {}, [], NaN]) {
    assert.throws(() => runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture', enabled: badEnabled }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID', 'invalid enabled ' + String(badEnabled));
  }
  assert.throws(() => runCommand(b.command, 'controls.setEnabled', { id: 'memory.capture', enabled: undefined }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.message === 'missing required field: enabled');
  // controls are strict: extra string fields (even explicit undefined) are COMMAND_INVALID before any hub call
  for (const input of [{ id: 'memory.capture', enabled: true, bogus: 1 }, { id: 'memory.capture', enabled: true, bogus: undefined }, { id: 'memory.capture', enabled: true, note: 'x' }]) {
    const extraKey = Object.keys(input).find((key) => key !== 'id' && key !== 'enabled');
    assert.throws(() => runCommand(b.command, 'controls.setEnabled', input), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.message === 'unknown field: ' + extraKey, 'setEnabled rejects ' + extraKey);
  }
  for (const input of [{ id: 'memory.capture', bogus: 1 }, { id: 'memory.capture', enabled: true }, { id: 'memory.capture', note: undefined }]) {
    const extraKey = Object.keys(input).find((key) => key !== 'id');
    assert.throws(() => runCommand(b.command, 'controls.clearOverride', input), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.message === 'unknown field: ' + extraKey, 'clearOverride rejects ' + extraKey);
  }
  assert.equal(JSON.stringify(b.switches.snapshot()), quiet, 'invalid control inputs changed no switch');
  // unknown ids surface as the hub's own FeatureSwitchError SWITCH_UNKNOWN, not re-coded
  for (const unknownId of ['no.such', 'UI.SHELL', 'ui.shell ', ' ui.shell', 'memory.capture.nope']) {
    assert.throws(() => runCommand(b.command, 'controls.setEnabled', { id: unknownId, enabled: true }), (e) => !(e instanceof CommandApiError) && e.name === 'FeatureSwitchError' && e.code === 'SWITCH_UNKNOWN', 'unknown id ' + unknownId);
    assert.throws(() => runCommand(b.command, 'controls.clearOverride', { id: unknownId }), (e) => !(e instanceof CommandApiError) && e.name === 'FeatureSwitchError' && e.code === 'SWITCH_UNKNOWN', 'unknown id ' + unknownId);
  }
  assert.equal(JSON.stringify(b.switches.snapshot()), quiet, 'unknown ids changed no switch');
});

test('arbitrary thrown values from packs, hub, getters and the gate are rethrown by identity; CommandApiError/CommandApi guards and plugin surface are exact', async (t) => {
  const sentinels = [new RangeError('boom'), { custom: true }, 'string-throw', 0, null];
  const caught = (fn) => { try { fn(); } catch (error) { return { threw: true, error }; } return { threw: false }; };
  for (const definition of NON_BATCH_ACTIONS) {
    for (const sentinel of sentinels) {
      const spies = makeSpies();
      const hub = makeHub({ registered: {} });
      if (definition.action.startsWith('controls.')) {
        const method = definition.action.slice('controls.'.length);
        hub[method] = () => { throw sentinel; };
      } else {
        const [group, rawMethod] = definition.action.split('.');
        const method = definition.action === 'skill.import' ? 'importDraft' : (definition.action === 'memory.approve-batch' ? 'approveBatch' : rawMethod);
        spies[PACK_KEYS[group]][method] = () => { throw sentinel; };
      }
      const api = new CommandApi({ memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, switches: hub });
      const outcome = caught(() => runCommand(api, definition.action, validInput(definition)));
      assert.equal(outcome.threw, true, definition.action + ' propagates a thrown sentinel');
      assert.equal(outcome.error, sentinel, definition.action + ' rethrows the exact sentinel value');
    }
  }
  // a throwing input getter propagates unchanged (snapshot happens before required validation)
  {
    const { api } = makeApi({ registered: {} });
    const sentinel = new RangeError('getter-boom');
    const input = { expectedRevision: 1, reviewer: 'a' };
    Object.defineProperty(input, 'nodeId', { enumerable: true, get() { throw sentinel; } });
    const outcome = caught(() => runCommand(api, 'memory.promote', input));
    assert.equal(outcome.threw, true); assert.equal(outcome.error, sentinel);
  }
  // a throwing gate (isEnabled) propagates unchanged, not wrapped and not turned into COMMAND_FEATURE_DISABLED
  {
    const hub = makeHub({ registered: allUiOn() });
    const sentinel = new RangeError('gate-boom');
    hub.isEnabled = () => { throw sentinel; };
    const spies = makeSpies();
    const api = new CommandApi({ memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, switches: hub });
    const outcome = caught(() => runCommand(api, 'memory.promote', validInput(EXPECTED_ACTIONS[0])));
    assert.equal(outcome.threw, true); assert.equal(outcome.error, sentinel); assert.equal(spies.calls.length, 0);
  }

  // #hasSwitch only treats SWITCH_UNKNOWN as 'not registered'; any other hub.get failure is rethrown by identity (no fail-open)
  {
    const hub = makeHub({ registered: allUiOn() });
    const sentinel = new RangeError('get-boom');
    hub.get = () => { throw sentinel; };
    const spies = makeSpies();
    const api = new CommandApi({ memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, switches: hub });
    const outcome = caught(() => runCommand(api, 'memory.promote', validInput(EXPECTED_ACTIONS[0])));
    assert.equal(outcome.threw, true); assert.equal(outcome.error, sentinel); assert.equal(spies.calls.length, 0, 'hub.get outage never reaches a domain pack');
    const codeLess = new Error('code-less hub failure');
    hub.get = () => { throw codeLess; };
    const outcome2 = caught(() => runCommand(api, 'memory.promote', validInput(EXPECTED_ACTIONS[0])));
    assert.equal(outcome2.error, codeLess); assert.equal(spies.calls.length, 0);
  }
  {
    // SWITCH_UNKNOWN from hub.get is exactly the one code treated as 'unregistered' and the command passes through
    const hub = makeHub({ registered: allUiOn() });
    const unknown = () => { const error = new Error('unknown feature switch'); error.code = 'SWITCH_UNKNOWN'; return error; };
    hub.get = () => { throw unknown(); };
    const spies = makeSpies();
    const api = new CommandApi({ memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, switches: hub });
    const result = runCommand(api, 'memory.promote', validInput(EXPECTED_ACTIONS[0]));
    assert.equal(result, spies.calls.at(-1).result); assert.equal(spies.calls.length, 1);
  }

  // CommandApiError shape
  const e1 = new CommandApiError('COMMAND_UNKNOWN');
  assert.ok(e1 instanceof Error); assert.ok(e1 instanceof CommandApiError);
  assert.equal(e1.name, 'CommandApiError'); assert.equal(e1.code, 'COMMAND_UNKNOWN'); assert.equal(e1.message, 'COMMAND_UNKNOWN');
  assert.equal(Object.hasOwn(e1, 'details'), false);
  const details = { action: 'memory.promote', switchId: 'ui.inbox' };
  const e2 = new CommandApiError('COMMAND_FEATURE_DISABLED', 'disabled', details);
  assert.equal(e2.message, 'disabled'); assert.equal(e2.details, details);
  assert.equal(Object.getPrototypeOf(CommandApiError), Error);

  // constructor guards every dependency method
  const valid = () => ({ memoryPack: makeSpies().memoryPack, experiencePack: makeSpies().experiencePack, skillPack: makeSpies().skillPack, rulePack: makeSpies().rulePack, switches: makeHub({ registered: {} }) });
  assert.doesNotThrow(() => new CommandApi(valid()));
  assert.throws(() => new CommandApi({}), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID' && e.name === 'CommandApiError');
  const guard = (mutate, label) => { const args = valid(); mutate(args); assert.throws(() => new CommandApi(args), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID', label); };
  for (const key of ['memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'switches']) {
    guard((args) => { args[key] = null; }, key + ' null');
    guard((args) => { args[key] = undefined; }, key + ' undefined');
    guard((args) => { args[key] = 'x'; }, key + ' string');
    guard((args) => { args[key] = {}; }, key + ' empty object');
  }
  for (const method of PACK_METHODS.memory) guard((args) => { args.memoryPack[method] = null; }, 'memoryPack.' + method);
  for (const method of PACK_METHODS.experience) guard((args) => { args.experiencePack[method] = 1; }, 'experiencePack.' + method);
  for (const method of PACK_METHODS.skill) guard((args) => { args.skillPack[method] = 'nope'; }, 'skillPack.' + method);
  for (const method of PACK_METHODS.rule) guard((args) => { args.rulePack[method] = null; }, 'rulePack.' + method);
  for (const method of ['setEnabled', 'clearOverride', 'get', 'isEnabled']) guard((args) => { args.switches[method] = null; }, 'switches.' + method);

  // plugin: name / inject list / service name / provide binding; missing service is COMMAND_INVALID
  assert.equal(commandApiPlugin.name, 'command-api');
  assert.deepEqual([...commandApiPlugin.inject], ['memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'featureSwitches']);
  assert.equal(typeof commandApiPlugin.apply, 'function');
  assert.equal(COMMAND_API_SERVICE, 'commandApi');
  const provided = [];
  const spies = makeSpies(); const hub = makeHub({ registered: {} });
  const fakeCtx = { memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, featureSwitches: hub, provide(name, value) { provided.push([name, value]); } };
  commandApiPlugin.apply(fakeCtx);
  assert.equal(provided.length, 1); assert.equal(provided[0][0], 'commandApi'); assert.ok(provided[0][1] instanceof CommandApi);
  assert.equal(runCommand(provided[0][1], 'memory.retire', { nodeId: 'n', expectedRevision: 1 }), spies.calls.at(-1).result);
  assert.throws(() => commandApiPlugin.apply({ experiencePack: spies.experiencePack, skillPack: spies.skillPack, rulePack: spies.rulePack, featureSwitches: hub, provide() {} }), (e) => e instanceof CommandApiError && e.code === 'COMMAND_INVALID');
  // the real kernel mount exposes the same service instance
  const b = await boot(t);
  assert.ok(b.command instanceof CommandApi); assert.equal(b.kernel.ctx.get(COMMAND_API_SERVICE), b.command);
});

test('no extra command audit: a successful command writes exactly the same rows as the direct domain call; gated/invalid commands write nothing', async (t) => {
  const b = await boot(t);
  const tables = b.store.all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((row) => row.name);
  assert.deepEqual(tables.filter((name) => /audit/i.test(name)), [], 'no audit table is created by the command layer');
  const m1 = b.memory.capture({ text: 'via command' });
  const m2 = b.memory.capture({ text: 'via direct pack' });
  const before = tableCounts(b.store);
  runCommand(b.command, 'memory.promote', { nodeId: m1.id, expectedRevision: 1, reviewer: 'ui' });
  const mid = tableCounts(b.store);
  b.memory.promote({ nodeId: m2.id, expectedRevision: 1, reviewer: 'direct' });
  const after = tableCounts(b.store);
  assert.deepEqual(deltas(before, mid), deltas(mid, after), 'the command adds no rows beyond the direct domain call');
  assert.deepEqual(deltas(mid, after), { gam_node_revisions: 1, gam_outbox: 1, governance_reviews: 1 });
  assert.equal(deltas(before, mid).write_commands, undefined, 'the command surface writes no command-audit rows of its own');
  assert.deepEqual(b.store.all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((row) => row.name), tables, 'the command surface creates no tables');
  // blocked commands write nothing at all
  const beforeBlocked = tableCounts(b.store);
  b.switches.setEnabled('ui.inbox', false);
  for (const attempt of [() => runCommand(b.command, 'memory.promote', { nodeId: m1.id, expectedRevision: 2, reviewer: 'x' }), () => runCommand(b.command, 'memory.retire', {}), () => runCommand(b.command, 'unknown.action', {})]) {
    assert.throws(attempt, (error) => error instanceof CommandApiError);
  }
  assert.deepEqual(tableCounts(b.store), beforeBlocked, 'blocked/invalid commands wrote no rows');
  // skill.reviewBatch adversarial boundary: trusted context, strict shape, switch gate and no delegation on structural errors.
  {
  const spies = makeSpies();
  const env = makeApi({ registered: allUiOn(), spies });
  const base = validInput(EXPECTED_ACTIONS.find((definition) => definition.action === 'skill.reviewBatch'));
  for (const context of [undefined, null, {}, { actor: '' }, { actor: '   ' }, { actor: 7 }, { actor: 'x', extra: 1 }, { actor: 'x', reason: '' }]) {
    assert.throws(() => env.api.execute('skill.reviewBatch', base, context), cErr('COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED'), 'context ' + JSON.stringify(context));
  }
  assert.equal(env.delegateCalls(), 0, 'context failures never reach any pack or hub write');
  const calls = [];
  const fake = (id) => ({ id, typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 7, data: { revHash: 'c'.repeat(64) } });
  const skillPack = {
    draft() {}, importDraft() {}, deprecate() {}, restore() {}, revise() {},
    activate(input) { calls.push(['activate', input]); return { ...fake(input.nodeId), state: 'active', revision: 8 }; },
    retire(input) { calls.push(['retire', input]); return { ...fake(input.nodeId), state: 'retired', revision: 8 }; },
    reviseTags(input) { calls.push(['reviseTags', input]); return { ...fake(input.nodeId), revision: 8 }; },
    get(id) { calls.push(['get', id]); return fake(id); },
  };
  const api = new CommandApi({ memoryPack: spies.memoryPack, experiencePack: spies.experiencePack, skillPack, rulePack: spies.rulePack, switches: makeHub({ registered: allUiOn() }) });
  const ok = api.execute('skill.reviewBatch', { ...base, actor: 'browser-evil', reason: 'business reason' }, { actor: 'trusted:actor', reason: 'trusted:reason' });
  assert.equal(ok.ok, true); assert.equal(ok.partial, false); assert.deepEqual(ok.summary, { requested: 1, succeeded: 1, failed: 0 });
  assert.deepEqual(ok.results, [{ index: 0, nodeId: 'node-1', ok: true, action: 'activate', state: 'active', revision: 8, revHash: 'c'.repeat(64), reviewer: 'alice' }]);
  assert.equal(calls.length, 2); assert.deepEqual(calls[0], ['get', 'node-1']);
  assert.equal(calls[1][1].actor, 'trusted:actor', 'browser actor is dropped, trusted context actor wins');
  assert.equal(calls[1][1].reason, 'trusted:reason', 'the trusted context reason wins for activate; browser/business reason never becomes channel attribution');
  assert.equal(Object.hasOwn(calls[1][1], 'extra'), false, 'reviewBatch is strict: extra input fields never reach the domain');
  const before = calls.length;
  const item = { nodeId: 'node-1', expectedRevision: 7, revHash: 'c'.repeat(64) };
  for (const bad of [
    { ...base, extra: 1 }, { ...base, decision: 'delete' }, { ...base, reviewer: '   ' }, { ...base, reviewer: 7 },
    { ...base, items: [] }, { ...base, items: 'x' }, { ...base, items: Array.from({ length: 101 }, (_, i) => ({ ...item, nodeId: 'n-' + i })) },
    { ...base, items: [{ ...item, extra: 1 }] }, { ...base, items: [{ nodeId: 'n', expectedRevision: 7 }] }, { ...base, items: [{ ...item, revHash: 'C'.repeat(64) }] },
    { ...base, items: [{ ...item, expectedRevision: 0 }] }, { ...base, items: [{ ...item, expectedRevision: 1.5 }] }, { ...base, items: [item, item] },
    { ...base, tags: ['x'] }, { ...base, decision: 'retire', reason: '   ' }, { ...base, decision: 'retire', tags: ['x'], reason: 'r' },
    { ...base, decision: 'label' }, { ...base, decision: 'label', tags: 'x' }, { ...base, decision: 'label', tags: Array.from({ length: 17 }, (_, i) => 't' + i) },
    { ...base, decision: 'label', tags: ['x'.repeat(41)] }, { ...base, decision: 'label', tags: [''] }, { ...base, decision: 'label', tags: [7] },
    { ...base, items: [Object.assign(Object.create({ nodeId: 'x' }), item)] },
  ]) assert.throws(() => api.execute('skill.reviewBatch', bad, { actor: 'trusted:actor' }), cErr('COMMAND_INVALID'), JSON.stringify(bad).slice(0, 120));
  assert.equal(calls.length, before, 'COMMAND_INVALID never delegates an item');
  // switch gate: own workbench switch off blocks the whole batch before any getter read or domain call
  const gated = makeApi({ registered: allUiOn({ 'ui.skill-manager': false }), spies });
  const bomb = makeBomb();
  let error = null; try { gated.api.execute('skill.reviewBatch', bomb.bomb, { actor: 'trusted:actor' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof CommandApiError && error.code === 'COMMAND_FEATURE_DISABLED');
  assert.deepEqual(error.details, { action: 'skill.reviewBatch', switchId: 'ui.skill-manager' });
  assert.equal(bomb.reads.count, 0); assert.equal(gated.delegateCalls(), 0);
  // non-plain inputs are rejected before context or delegate
  for (const bad of [null, [], 'text', 1]) assert.throws(() => api.execute('skill.reviewBatch', bad, { actor: 'trusted:actor' }), cErr('COMMAND_INVALID'));
  assert.equal(calls.length, before);
  }
});
