import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { INDEX_ENGINE_SERVICE, INDEX_SWITCHES, IndexEngineError, indexEnginePlugin } from '../src/index.js';

async function boot(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k5a-index-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin, options.provider === undefined ? {} : { provider: options.provider }).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  return { kernel, root, store: kernel.ctx.get('sqliteStore'), graph: kernel.ctx.get('gamGraph'), embedding: kernel.ctx.get('embeddingLocal'), switches: kernel.ctx.get('featureSwitches'), index: kernel.ctx.get(INDEX_ENGINE_SERVICE) };
}
function err(code) { return (error) => error instanceof IndexEngineError && error.code === code; }
function doc(id, textValue, extra = {}) {
  return { nodeId: id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', text: textValue, title: '', tags: [], scope: 'global', updatedAt: '2026-12-22T00:00:00.000Z', ...extra };
}
const M1 = doc('m1', '关闭句柄后再删除临时目录', { title: '临时目录清理', theme: 'storage', tags: ['windows', 'temp'] });
const E1 = doc('e1', 'Always write a failing test before fixing production code', { typeId: 'experience.lesson', title: 'Test first', theme: 'testing', tags: ['testing'] });

test('index registers one switch, builds FTS5 plus vectors, and returns CandidateRef triples', async (t) => {
  const { index, store } = await boot(t);
  assert.equal(INDEX_SWITCHES.length, 1);
  assert.equal(typeof index.status, 'function');
  const u1 = index.upsert(M1); const u2 = index.upsert(E1);
  assert.equal(u1.vector, true); assert.equal(u2.vector, true);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 2);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 2);
  const zh = index.searchLexical('关闭句柄 临时目录');
  assert.ok(zh.length >= 1);
  assert.equal(zh[0].nodeId, 'm1');
  assert.deepEqual(Object.keys(zh[0]).sort(), ['nodeId', 'reason', 'score']);
  assert.ok(zh[0].score > 0 && zh[0].score <= 1);
  assert.equal(index.searchLexical('关闭句柄 临时目录').every((item) => item.nodeId !== 'e1'), true);
  assert.ok(index.searchLexical('failing test production code').some((item) => item.nodeId === 'e1'));
  const sem = index.searchSemantic('关闭句柄 临时目录');
  assert.equal(sem.status, 'ok');
  assert.equal(sem.candidates[0].nodeId, 'm1');
  assert.equal(sem.candidates[0].reason, 'semantic');
  assert.equal(sem.candidates.length, 1);
  const fused = index.search('关闭句柄后再删除临时目录');
  assert.equal(fused.status, 'ok');
  assert.equal(fused.candidates[0].nodeId, 'm1');
  assert.ok(['semantic', 'hybrid', 'lexical'].includes(fused.candidates[0].reason));
  const stats = index.stats();
  assert.equal(stats.total, 2); assert.equal(stats.byType['memory.fact'], 1); assert.equal(stats.byType['experience.lesson'], 1);
  assert.deepEqual(stats.byState, { active: 2 }); assert.equal(stats.vectorsReady, 2);
  assert.equal(stats.embedding.available, true);
});

test('semantic search pauses without falling back to lexical when embedding is off or unavailable', async (t) => {
  const { index, switches } = await boot(t);
  index.upsert(M1);
  switches.setEnabled('retrieval.embedding', false);
  const paused = index.search('关闭句柄 临时目录');
  assert.equal(paused.status, 'paused'); assert.equal(paused.candidates.length, 0);
  assert.equal(paused.code, 'EMBEDDING_DISABLED'); assert.match(paused.reason, /disabled/);
  const pausedSemantic = index.searchSemantic('关闭句柄');
  assert.equal(pausedSemantic.status, 'paused'); assert.equal(pausedSemantic.candidates.length, 0);
  assert.ok(index.searchLexical('关闭句柄').length >= 1, 'explicit lexical can still be called');
  switches.setEnabled('retrieval.embedding', true);
  assert.equal(index.search('关闭句柄 临时目录').status, 'ok');
});

test('an unavailable provider leaves vectors null and pauses automatic search with a reason', async (t) => {
  const provider = { id: 'missing-local-model', dimension: 8, available: false, reason: 'no model weights installed', embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; } };
  const { index } = await boot(t, { provider });
  index.upsert(M1);
  const stats = index.stats();
  assert.equal(stats.vectorsReady, 0);
  assert.equal(stats.embedding.available, false);
  const result = index.search('关闭句柄');
  assert.equal(result.status, 'paused'); assert.equal(result.candidates.length, 0);
  assert.match(result.reason, /model weights/);
  assert.ok(index.searchLexical('关闭句柄').length >= 1);
});

test('state, type, tags, scope, updatedAfter and asOf filters are applied; automatic search defaults to active and candidate', async (t) => {
  const { index } = await boot(t);
  index.upsert(M1);
  index.upsert(doc('draft1', '关闭句柄后再删除草稿临时目录', { state: 'draft', tags: ['windows'] }));
  index.upsert(doc('candidate1', '关闭句柄后再删除候选临时目录', { state: 'candidate' }));
  index.upsert(doc('retired1', '关闭句柄后再删除退役临时目录', { state: 'retired' }));
  index.upsert(doc('rejected1', '关闭句柄后再删除拒绝临时目录', { state: 'rejected' }));
  index.upsert(doc('expired1', '关闭句柄后再删除旧临时目录', { validUntil: '2026-12-22T00:00:00.000Z' }));
  let auto = index.search('关闭句柄后再删除临时目录');
  assert.equal(auto.status, 'ok');
  assert.equal(auto.candidates.some((item) => item.nodeId === 'draft1'), false);
  assert.equal(auto.candidates.some((item) => item.nodeId === 'retired1'), false);
  assert.equal(auto.candidates.some((item) => item.nodeId === 'rejected1'), false);
  assert.equal(auto.candidates.some((item) => item.nodeId === 'm1'), true);
  assert.equal(auto.candidates.some((item) => item.nodeId === 'candidate1'), true, 'candidate is included by default');
  assert.ok(index.searchLexical('关闭句柄后再删除临时目录', { states: ['draft'] }).some((item) => item.nodeId === 'draft1'));
  assert.ok(index.searchSemantic('关闭句柄后再删除临时目录', { states: ['draft'] }).candidates.length >= 1);
  assert.equal(index.search('关闭句柄后再删除临时目录', { states: ['draft'] }).candidates[0].nodeId, 'draft1');
  assert.equal(index.search('关闭句柄后再删除临时目录', { states: ['retired'] }).candidates.some((item) => item.nodeId === 'retired1'), true, 'explicit states still reach retired');
  assert.equal(index.search('关闭句柄后再删除临时目录', { states: ['rejected'] }).candidates.some((item) => item.nodeId === 'rejected1'), true, 'explicit states still reach rejected');
  assert.equal(index.searchLexical('关闭句柄', { typeIds: ['experience.lesson'] }).length, 0);
  assert.equal(index.searchLexical('关闭句柄', { tags: ['windows', 'temp'] }).some((item) => item.nodeId === 'm1'), true);
  assert.equal(index.searchLexical('关闭句柄', { tags: ['windows', 'missing'] }).some((item) => item.nodeId === 'm1'), false);
  assert.equal(index.searchLexical('关闭句柄', { scope: 'global' }).length >= 1, true);
  assert.equal(index.searchLexical('关闭句柄', { scope: 'missing' }).length, 0);
  assert.equal(index.searchLexical('关闭句柄', { updatedAfter: '2026-12-23T00:00:00Z' }).length, 0);
  assert.equal(index.searchSemantic('关闭句柄', { asOf: '2026-12-21T00:00:00Z' }).candidates.some((item) => item.nodeId === 'expired1'), true);
  assert.equal(index.searchSemantic('关闭句柄', { asOf: '2026-12-23T00:00:00Z' }).candidates.some((item) => item.nodeId === 'expired1'), false);
});

test('a changed model namespace or a high threshold excludes old vectors without reindexing by guessing', async (t) => {
  const { index, store } = await boot(t);
  index.upsert(M1);
  const hit = index.searchSemantic('关闭句柄 临时目录');
  assert.equal(hit.candidates[0].nodeId, 'm1');
  assert.equal(index.searchSemantic('关闭句柄 临时目录', { minScore: 0.9999 }).candidates.length, 0);
  store.run("UPDATE engram_index_docs SET model_id = 'other-model' WHERE node_id = 'm1'");
  assert.equal(index.searchSemantic('关闭句柄 临时目录').candidates.length, 0);
  assert.equal(index.stats().vectorsReady, 0);
  index.upsert(M1);
  assert.equal(index.searchSemantic('关闭句柄 临时目录').candidates[0].nodeId, 'm1');
});

test('expandNeighbors follows one GAM layer, stays inside filters, and marks the relation', async (t) => {
  const { index, graph } = await boot(t);
  for (const id of ['m1', 'n2', 'n3']) graph.createNode({ id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: id } });
  graph.addEdge({ fromId: 'm1', relation: 'related-to', toId: 'n2' });
  graph.addEdge({ fromId: 'n3', relation: 'incoming-link', toId: 'm1' });
  index.upsert(M1);
  index.upsert(doc('n2', 'unrelated neighbor text about oceans and ships', { state: 'active' }));
  index.upsert(doc('n3', 'incoming neighbor text about mountains and stars', { state: 'draft' }));
  const expanded = index.expandNeighbors([{ nodeId: 'm1', score: 0.9, reason: 'seed' }], { states: ['active'] });
  assert.equal(expanded[0].nodeId, 'm1');
  assert.equal(expanded.some((item) => item.nodeId === 'n2' && item.reason === 'graph:related-to'), true);
  assert.equal(expanded.some((item) => item.nodeId === 'n3'), false, 'draft neighbor filtered out');
  assert.equal(expanded.find((item) => item.nodeId === 'n2').score, 0.45);
  const withDraft = index.expandNeighbors([{ nodeId: 'm1', score: 0.9, reason: 'seed' }], { states: ['active', 'draft'] });
  assert.equal(withDraft.some((item) => item.nodeId === 'n3' && item.reason === 'graph:incoming-link'), true);
  const expandedSearch = index.search('关闭句柄后再删除临时目录', { expand: true, limit: 5 });
  assert.equal(expandedSearch.candidates.some((item) => item.nodeId === 'm1'), true);
});

test('rebuild recreates memory, experience and skill docs from GAM plus skill files', async (t) => {
  const { index, graph, root } = await boot(t);
  graph.createNode({ id: 'mem1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: '关闭句柄后再删除临时目录', title: '句柄清理', theme: 'storage', tags: ['windows'], scope: 'global' } });
  graph.createNode({ id: 'exp1', typeId: 'experience.lesson', schemaVersion: 1, state: 'active', data: { text: 'Always write a failing test before fixing code', title: 'Test first', theme: 'testing', tags: ['testing'], conditions: ['ci'], scope: 'project' } });
  graph.createNode({ id: 'cand1', typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', data: { text: 'candidate only zebra phrase', title: 'candidate' } });
  const revHash = 'a'.repeat(64);
  graph.createNode({ id: 'skill1', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: { name: 'Zanzibar skill', description: 'A skill about special phrases', whenToUse: 'for zanzibar', tags: ['skills'], revHash, files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 10 }] } });
  const dir = path.join(root, 'content', 'skills', 'skill1', revHash);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: Zanzibar skill\n---\n\nUse the zanzibar phrase in the body.');
  const result = index.rebuild();
  assert.equal(result.indexed, 4);
  assert.equal(result.vectors, 4);
  assert.equal(index.stats().total, 4);
  assert.ok(index.searchLexical('zanzibar phrase').some((item) => item.nodeId === 'skill1'));
  assert.ok(index.searchLexical('failing test fixing code').some((item) => item.nodeId === 'exp1'));
  assert.ok(index.search('关闭句柄后再删除临时目录').candidates.some((item) => item.nodeId === 'mem1'));
  assert.equal(index.search('candidate only zebra phrase').candidates.some((item) => item.nodeId === 'cand1'), true, 'candidate is included in the default search states');
  assert.ok(index.searchLexical('zebra phrase').some((item) => item.nodeId === 'cand1'));
});

test('upsert/remove/clear validate input, are idempotent and respect retrieval.index switch', async (t) => {
  const { index, switches } = await boot(t);
  index.upsert(M1); index.upsert(M1);
  assert.equal(index.stats().total, 1);
  assert.throws(() => index.upsert({ ...M1, bogus: true }), err('INDEX_INVALID'));
  assert.throws(() => index.upsert({ ...M1, text: '' }), err('INDEX_INVALID'));
  assert.equal(index.remove('m1'), true);
  assert.equal(index.remove('m1'), false);
  assert.equal(index.searchLexical('关闭句柄').length, 0);
  index.upsert(M1);
  assert.equal(index.clear(), 1);
  assert.equal(index.stats().total, 0);
  switches.setEnabled('retrieval.index', false);
  assert.throws(() => index.upsert(M1), err('INDEX_FEATURE_DISABLED'));
  assert.throws(() => index.search('x'), err('INDEX_FEATURE_DISABLED'));
  switches.setEnabled('retrieval.index', true);
  assert.equal(index.upsert(M1).nodeId, 'm1');
});

test('stateful search option getters are read once into a snapshot', async (t) => {
  const { index } = await boot(t);
  index.upsert(M1);
  let reads = 0;
  const opts = {};
  Object.defineProperty(opts, 'states', { enumerable: true, get() { reads += 1; return reads === 1 ? ['active'] : ['draft']; } });
  const lexical = index.searchLexical('关闭句柄', opts);
  assert.equal(reads, 1);
  assert.ok(lexical.some((item) => item.nodeId === 'm1'));
  let second = 0;
  const opts2 = {};
  Object.defineProperty(opts2, 'states', { enumerable: true, get() { second += 1; return second === 1 ? ['active'] : ['draft']; } });
  const auto = index.search('关闭句柄', opts2);
  assert.equal(second, 1);
  assert.equal(auto.status, 'ok');
  assert.ok(auto.candidates.some((item) => item.nodeId === 'm1'));
});

test('expandNeighbors validates options, takes the max parent score, and lexical queries do not silently drop later terms', async (t) => {
  const { index, graph } = await boot(t);
  assert.throws(() => index.expandNeighbors([], null), err('INDEX_INVALID'));
  assert.throws(() => index.expandNeighbors([], []), err('INDEX_INVALID'));
  assert.throws(() => index.expandNeighbors([], 42), err('INDEX_INVALID'));
  for (const id of ['p1', 'p2', 'common']) graph.createNode({ id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: id } });
  graph.addEdge({ fromId: 'p1', relation: 'low-link', toId: 'common' });
  graph.addEdge({ fromId: 'p2', relation: 'high-link', toId: 'common' });
  index.upsert(doc('common', 'neighbor target common doc'));
  const lowFirst = index.expandNeighbors([{ nodeId: 'p1', score: 0.1, reason: 'seed' }, { nodeId: 'p2', score: 0.9, reason: 'seed' }]);
  const highFirst = index.expandNeighbors([{ nodeId: 'p2', score: 0.9, reason: 'seed' }, { nodeId: 'p1', score: 0.1, reason: 'seed' }]);
  assert.equal(lowFirst.find((item) => item.nodeId === 'common').score, 0.45);
  assert.equal(highFirst.find((item) => item.nodeId === 'common').score, 0.45);
  index.upsert(doc('long', 'omega only here'));
  const longQuery = Array.from({ length: 40 }, (_, i) => 'term' + (i + 1)).join(' ') + ' omega';
  assert.ok(index.searchLexical(longQuery).some((item) => item.nodeId === 'long'));
});
