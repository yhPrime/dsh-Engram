// M7 S2a: rule.directive is an indexable material type. Its derived document carries only
// title/text/scope plus ordinary metadata; the gate-only conditional flag is never indexed.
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
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { INDEX_ENGINE_SERVICE, indexEnginePlugin } from '../src/index.js';

async function bootRuleIndex(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m7-rule-index-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(contentFsPlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(featureSwitchHubPlugin);
  await mount(embeddingLocalPlugin);
  await mount(indexEnginePlugin);
  return {
    graph: kernel.ctx.get('gamGraph'),
    index: kernel.ctx.get(INDEX_ENGINE_SERVICE),
    store: kernel.ctx.get('sqliteStore'),
  };
}

const rule = (overrides = {}) => ({
  title: 'Release gateway rule',
  text: '用户明确要求：提交前运行 gatewaytoken 检查。',
  scope: 'repository scopechecktoken',
  environment: 'production',
  conditional: true,
  ...overrides,
});

test('rule.directive is projected live and on rebuild; its document uses title/text/scope and omits the conditional flag', async (t) => {
  const b = await bootRuleIndex(t);
  const data = rule();
  const node = b.graph.createNode({
    id: 'rule:index:gateway', typeId: 'rule.directive', schemaVersion: 1, state: 'active', data,
  });
  assert.equal(node.typeId, 'rule.directive');
  b.index.syncPending();
  const doc = b.store.get('SELECT type_id, state, title, text, scope, environment FROM engram_index_docs WHERE node_id = ?', node.id);
  assert.deepEqual({ ...doc }, {
    type_id: 'rule.directive', state: 'active', title: data.title, text: [data.title, data.text, data.scope].join('\n'),
    scope: data.scope, environment: data.environment,
  });
  for (const token of ['gatewaytoken', 'scopechecktoken', 'release']) {
    assert.ok(b.index.searchLexical(token).some((candidate) => candidate.nodeId === node.id), token + ' must be searchable');
  }
  assert.deepEqual(b.index.searchLexical('conditional'), [], 'conditional boolean/name is not derived text');
  assert.deepEqual(b.index.searchLexical('true'), [], 'boolean serialization is not derived text');

  // A rebuild reproduces the same rule document; the type is in the persistent allowlist,
  // not merely accepted by a one-off sync path.
  const rebuilt = b.index.rebuild();
  assert.equal(rebuilt.indexed, 1);
  const after = b.store.get('SELECT type_id, state, title, text, scope, environment FROM engram_index_docs WHERE node_id = ?', node.id);
  assert.deepEqual({ ...after }, { ...doc });
  assert.ok(b.index.searchLexical('gatewaytoken').some((candidate) => candidate.nodeId === node.id));
  assert.deepEqual(b.index.searchLexical('conditional'), []);
});

test('retired and conditional-draft rule documents never become active by indexing; active rules carry no boolean material', async (t) => {
  const b = await bootRuleIndex(t);
  const active = b.graph.createNode({
    id: 'rule:index:active', typeId: 'rule.directive', schemaVersion: 1, state: 'active',
    data: rule({ title: 'Active rule', text: '用户明确要求：使用 activegatewaytoken 输出。', scope: 'project', conditional: false }),
  });
  const draft = b.graph.createNode({
    id: 'rule:index:conditional-draft', typeId: 'rule.directive', schemaVersion: 1, state: 'draft',
    data: rule({ title: 'Pending build directive', text: '用户要求：只要开始构建就运行 draftgatewaytoken 检查。', scope: 'project', conditional: true }),
  });
  const retired = b.graph.createNode({
    id: 'rule:index:retired', typeId: 'rule.directive', schemaVersion: 1, state: 'active',
    data: rule({ title: 'Soon retired', text: '用户禁止使用 retiredgatewaytoken 输出。', scope: 'project', conditional: true }),
  });
  b.graph.transitionNode({ nodeId: retired.id, expectedRevision: retired.revision, toState: 'retired' });
  b.index.syncPending();
  const stateOf = (nodeId) => b.store.get('SELECT state FROM engram_index_docs WHERE node_id = ?', nodeId)?.state ?? null;
  assert.equal(stateOf(active.id), 'active');
  assert.equal(stateOf(draft.id), 'draft', 'a dormant conditional candidate is indexed only in its draft state');
  assert.equal(stateOf(retired.id), 'retired');
  assert.equal(b.index.searchLexical('activegatewaytoken').some((candidate) => candidate.nodeId === active.id), true);
  assert.equal(b.index.searchLexical('draftgatewaytoken').some((candidate) => candidate.nodeId === draft.id), true);
  assert.deepEqual(b.store.all('SELECT node_id, state FROM engram_index_docs ORDER BY node_id'), [
    { node_id: active.id, state: 'active' },
    { node_id: draft.id, state: 'draft' },
    { node_id: retired.id, state: 'retired' },
  ]);
  const v2 = b.graph.createNode({ id: 'rule:index:v2-trigger', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: { title: 'V2 trigger title', text: 'V2 body must not be indexed', scope: 'project', environment: 'production-env', recall: { positions: ['topic-hit'], text: 'v2triggeronlytoken' }, proposedRecall: { positions: ['task-before'], text: 'v2proposedonlytoken' } } });
  b.index.syncPending();
  const v2doc = b.store.get('SELECT text, state FROM engram_index_docs WHERE node_id = ?', v2.id);
  assert.equal(v2doc.state, 'active');
  assert.equal(v2doc.text, ['V2 trigger title', 'v2triggeronlytoken', 'project', 'production-env'].join('\n'));
  assert.ok(b.index.searchLexical('v2triggeronlytoken').some((candidate) => candidate.nodeId === v2.id));
  assert.deepEqual(b.index.searchLexical('v2proposedonlytoken'), []);
  assert.deepEqual(b.index.searchLexical('must'), [], 'body-only token is not in the v2 trigger document');
});
