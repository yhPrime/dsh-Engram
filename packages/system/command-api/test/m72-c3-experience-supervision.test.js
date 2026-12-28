// M7.2c3 experience supervision command tests.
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

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c3-cmd-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: dir }).whenReady();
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
  return { kernel, switches, experience: kernel.ctx.get('experiencePack'), governance: kernel.ctx.get('governance'), graph: kernel.ctx.get('gamGraph'), command: kernel.ctx.get(COMMAND_API_SERVICE) };
}
const CTX = Object.freeze({ actor: 'ui:inbox', reason: 'ui:supervision' });
function active(b, text) {
  const gate = b.kernel.ctx.get('writeGate');
  const n = b.experience.capture({ text, conditions: ['tests'], scope: 'tests' });
  let current = gate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  return gate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
}
function cErr(code) { return (e) => e instanceof CommandApiError && e.code === code; }

test('experience.weaken is an additive supervision action with trusted actor/reason audit and no approval semantics', async (t) => {
  const b = await boot(t);
  const node = active(b, 'weaken target lesson');
  const weakened = b.command.execute('experience.weaken', { nodeId: node.id, expectedRevision: node.revision }, CTX);
  assert.equal(weakened.state, 'weakened'); assert.equal(weakened.revision, node.revision + 1);
  assert.equal(b.experience.get(node.id).state, 'weakened');
  const rev = b.graph.listRevisions(node.id).at(-1);
  assert.equal(rev.actor, CTX.actor); assert.equal(rev.reason, CTX.reason);
  assert.equal(b.governance.listReviews({ nodeId: node.id }).length, 0, 'supervision never writes an approve review');
});

test('experience.retire keeps legacy behavior without context and passes trusted actor/reason with context', async (t) => {
  const b = await boot(t);
  const first = b.experience.capture({ text: 'retire legacy lesson', conditions: ['tests'], scope: 'tests' });
  const retired = b.command.execute('experience.retire', { nodeId: first.id, expectedRevision: first.revision });
  assert.equal(retired.state, 'retired');
  const second = active(b, 'retire trusted lesson');
  const trusted = b.command.execute('experience.retire', { nodeId: second.id, expectedRevision: second.revision }, { actor: 'operator:alice', reason: 'manual-retire' });
  assert.equal(trusted.state, 'retired');
  const rev = b.graph.listRevisions(second.id).at(-1);
  assert.equal(rev.actor, 'operator:alice'); assert.equal(rev.reason, 'manual-retire');
});

test('experience.supersede requires byNodeId and creates the superseded-by edge with trusted audit', async (t) => {
  const b = await boot(t);
  const oldNode = active(b, 'superseded old lesson');
  const replacement = b.experience.capture({ text: 'replacement lesson', conditions: ['tests'], scope: 'tests' });
  const result = b.command.execute('experience.supersede', { nodeId: oldNode.id, expectedRevision: oldNode.revision, byNodeId: replacement.id }, CTX);
  assert.equal(result.state, 'superseded');
  assert.equal(b.graph.listEdges({ fromId: oldNode.id, relation: 'superseded-by', toId: replacement.id }).length, 1);
  const rev = b.graph.listRevisions(oldNode.id).at(-1);
  assert.equal(rev.actor, CTX.actor); assert.equal(rev.reason, CTX.reason);
});

test('weaken and supersede require a trusted context with non-empty actor and fail before any state change', async (t) => {
  const b = await boot(t);
  const node = active(b, 'context required lesson');
  const replacement = b.experience.capture({ text: 'context replacement', conditions: ['tests'], scope: 'tests' });
  const before = b.graph.listRevisions(node.id).length;
  for (const context of [undefined, null, {}, { actor: '   ' }, { actor: 'ui:inbox', extra: 1 }]) {
    assert.throws(() => b.command.execute('experience.weaken', { nodeId: node.id, expectedRevision: node.revision }, context), cErr('COMMAND_SUPERVISION_CONTEXT_REQUIRED'), JSON.stringify(context));
    assert.throws(() => b.command.execute('experience.supersede', { nodeId: node.id, expectedRevision: node.revision, byNodeId: replacement.id }, context), cErr('COMMAND_SUPERVISION_CONTEXT_REQUIRED'), JSON.stringify(context));
  }
  assert.equal(b.experience.get(node.id).state, 'active');
  assert.equal(b.graph.listRevisions(node.id).length, before);
});

test('browser actor/reason are overridden by trusted context for supervision commands', async (t) => {
  const b = await boot(t);
  const node = active(b, 'spoof supervision lesson');
  b.command.execute('experience.weaken', { nodeId: node.id, expectedRevision: node.revision, actor: 'browser:evil', reason: 'spoof' }, { actor: 'ui:inbox' });
  const rev = b.graph.listRevisions(node.id).at(-1);
  assert.equal(rev.actor, 'ui:inbox'); assert.equal(rev.reason, 'ui:experience.weaken');
});

test('missing required supervision fields and wrong revision fail closed with zero mutation', async (t) => {
  const b = await boot(t);
  const node = active(b, 'validation supervision lesson');
  assert.throws(() => b.command.execute('experience.supersede', { nodeId: node.id, expectedRevision: node.revision }, CTX), cErr('COMMAND_INVALID'));
  assert.throws(() => b.command.execute('experience.weaken', { nodeId: node.id, expectedRevision: 99 }, CTX), (e) => !(e instanceof CommandApiError));
  assert.equal(b.experience.get(node.id).state, 'active');
  assert.equal(b.experience.get(node.id).revision, node.revision);
});

test('supervision feature gate and lifecycle switch are enforced before mutation', async (t) => {
  const b = await boot(t);
  const node = active(b, 'lifecycle switch lesson');
  b.switches.setEnabled('ui.inbox', false);
  assert.throws(() => b.command.execute('experience.weaken', { nodeId: node.id, expectedRevision: node.revision }, CTX), cErr('COMMAND_FEATURE_DISABLED'));
  b.switches.setEnabled('ui.inbox', true);
  b.switches.setEnabled('experience.lifecycle', false);
  assert.throws(() => b.command.execute('experience.weaken', { nodeId: node.id, expectedRevision: node.revision }, CTX), (e) => e.code === 'EXPERIENCE_FEATURE_DISABLED');
  assert.equal(b.experience.get(node.id).state, 'active');
});

test('verify/activate remain internal diagnostics and CommandApi constructor fails closed when supervision methods are unavailable', () => {
  const noop = () => {};
  const pack = (...methods) => Object.fromEntries(methods.map((method) => [method, noop]));
  const switches = { setEnabled: noop, clearOverride: noop, get() { const e = new Error('unknown'); e.code = 'SWITCH_UNKNOWN'; throw e; }, isEnabled: () => true };
  assert.throws(() => new CommandApi({ memoryPack: pack('promote', 'approveBatch', 'reject', 'retire'), experiencePack: pack('verify', 'activate', 'retire', 'addSource', 'attachEvidence', 'recordOutcome'), skillPack: pack('draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise'), rulePack: pack('capture', 'activate', 'retire'), switches }), cErr('COMMAND_INVALID'));
  const api = new CommandApi({ memoryPack: pack('promote', 'approveBatch', 'reject', 'retire'), experiencePack: pack('verify', 'activate', 'retire', 'weaken', 'supersede', 'addSource', 'attachEvidence', 'recordOutcome'), skillPack: pack('draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise'), rulePack: pack('capture', 'activate', 'retire'), switches });
  const actions = api.listActions();
  assert.ok(actions.some((entry) => entry.action === 'experience.weaken'));
  assert.ok(actions.some((entry) => entry.action === 'experience.supersede'));
  assert.equal(actions.find((entry) => entry.action === 'experience.supersede').required.includes('byNodeId'), true);
  assert.equal(actions.filter((entry) => entry.action.startsWith('experience.')).some((entry) => entry.title.toLowerCase().includes('approve') || entry.title.toLowerCase().includes('promote experience')), false);
});
