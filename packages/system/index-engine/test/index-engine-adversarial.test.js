// plan: K5a index-engine adversarial coverage: 16-method frozen contract, upsert snapshot/validation,
// replacement semantics, FTS5 special characters/Chinese/case folding, BM25 ordering and score
// monotonicity [REGRESSION], filter boundaries, semantic namespace/threshold with an injected provider,
// paused-no-lexical-fallback, RRF triple-only CandidateRefs and math, one-layer bidirectional
// expandNeighbors, rebuild from GAM+skill files with transaction rollback and untouched GAM,
// remove/clear/stats, switch guards, stateful option snapshots, and controlled errors.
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
import { EmbeddingLocal, embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { INDEX_ENGINE_CONTRACT, INDEX_ENGINE_METHODS } from 'engram-contracts';
import {
  INDEX_ENGINE_SERVICE, INDEX_SWITCHES, IndexEngine, IndexEngineError,
  indexEnginePlugin, registerIndexDefinition,
} from '../src/index.js';

const invalid = (error) => error instanceof IndexEngineError && error.code === 'INDEX_INVALID';
const disabled = (error) => error instanceof IndexEngineError && error.code === 'INDEX_FEATURE_DISABLED';
const allOn = { isEnabled: () => true };
const closeTo = (actual, expected, eps = 1e-9) => Math.abs(actual - expected) <= eps;
const ids = (items) => items.map((item) => item.nodeId).sort();
const isTriple = (item) => {
  const keys = Object.keys(item).sort();
  return keys.length === 3 && keys[0] === 'nodeId' && keys[1] === 'reason' && keys[2] === 'score'
    && typeof item.nodeId === 'string' && typeof item.reason === 'string'
    && typeof item.score === 'number' && Number.isFinite(item.score) && Object.isFrozen(item);
};
function doc(id, textValue, extra = {}) {
  return {
    nodeId: id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', text: textValue,
    title: '', tags: [], scope: 'global', updatedAt: '2026-12-22T00:00:00.000Z', ...extra,
  };
}
const M1 = doc('m1', '关闭句柄后再删除临时目录', { title: '临时目录清理', theme: 'storage', tags: ['windows', 'temp'] });
const E1 = doc('e1', 'Always write a failing test before fixing production code', { typeId: 'experience.lesson', title: 'Test first', theme: 'testing', tags: ['testing'] });

async function boot(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k5a-index-adv-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin, options.provider === undefined ? {} : { provider: options.provider }).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  return {
    kernel, root, store: kernel.ctx.get('sqliteStore'), graph: kernel.ctx.get('gamGraph'),
    embedding: kernel.ctx.get('embeddingLocal'), switches: kernel.ctx.get('featureSwitches'),
    index: kernel.ctx.get(INDEX_ENGINE_SERVICE),
  };
}

test('index contract freezes sixteen methods, one switch and the exact plugin wiring', async (t) => {
  const { index, switches } = await boot(t);
  assert.deepEqual(INDEX_ENGINE_CONTRACT, { id: 'engram.index', version: '1.1.0' });
  assert.ok(Object.isFrozen(INDEX_ENGINE_CONTRACT));
  assert.equal(INDEX_ENGINE_METHODS.length, 16);
  assert.deepEqual([...INDEX_ENGINE_METHODS], [
    'upsert', 'remove', 'clear', 'rebuild', 'search', 'searchLexical', 'searchSemantic', 'expandNeighbors', 'stats',
    'syncPending', 'syncNode', 'status', 'rebuildAndVerify', 'semanticObserve', 'semanticStep', 'semanticStatus',
  ]);
  assert.ok(Object.isFrozen(INDEX_ENGINE_METHODS));
  assert.throws(() => { INDEX_ENGINE_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(Object.getOwnPropertyNames(IndexEngine.prototype).sort(), ['constructor', ...INDEX_ENGINE_METHODS].sort());
  for (const method of INDEX_ENGINE_METHODS) assert.equal(typeof IndexEngine.prototype[method], 'function', method);
  assert.equal(INDEX_ENGINE_SERVICE, 'indexEngine');
  assert.equal(indexEnginePlugin.name, 'index-engine');
  assert.deepEqual(indexEnginePlugin.inject, ['sqliteStore', 'gamGraph', 'embeddingLocal', 'featureSwitches', 'contentFs']);
  assert.equal(typeof indexEnginePlugin.apply, 'function');
  assert.equal(typeof registerIndexDefinition, 'function');
  assert.equal(INDEX_SWITCHES.length, 1);
  assert.equal(INDEX_SWITCHES[0].id, 'retrieval.index');
  assert.equal(INDEX_SWITCHES[0].owner, 'index-engine');
  assert.equal(INDEX_SWITCHES[0].default, true);
  assert.deepEqual(INDEX_SWITCHES[0].effect, { frontend: 'controls.retrieval.index', backend: 'index-engine.enabled' });
  assert.ok(Object.isFrozen(INDEX_SWITCHES) && Object.isFrozen(INDEX_SWITCHES[0]) && Object.isFrozen(INDEX_SWITCHES[0].effect));
  assert.throws(() => { INDEX_SWITCHES[0].owner = 'other'; }, TypeError);
  const snapshot = switches.snapshot().filter((item) => item.id.startsWith('retrieval.'));
  assert.equal(snapshot.length, 2);
  const indexSwitch = snapshot.find((item) => item.id === 'retrieval.index');
  assert.equal(indexSwitch.owner, 'index-engine');
  assert.equal(indexSwitch.default, true);
  assert.equal(indexSwitch.enabled, true);
  assert.deepEqual(indexSwitch.effect, { frontend: 'controls.retrieval.index', backend: 'index-engine.enabled' });
  assert.equal(typeof index.status, 'function', 'M1a projector status() is available on the instance');
  assert.deepEqual(Object.keys(index.stats()).sort(), ['byState', 'byType', 'embedding', 'total', 'vectorsReady']);
  registerIndexDefinition(switches);
  registerIndexDefinition(switches);
  assert.equal(switches.snapshot().filter((item) => item.id === 'retrieval.index').length, 1);
});

test('constructor validates every collaborator shape with INDEX_INVALID', async (t) => {
  const { store, graph, embedding, switches, root } = await boot(t);
  const good = { store, graph, embedding, switches, contentFs: { dataRoot: root } };
  for (const key of ['store', 'graph', 'embedding', 'switches', 'contentFs']) {
    const args = { ...good };
    delete args[key];
    assert.throws(() => new IndexEngine(args), invalid, 'missing ' + key);
  }
  assert.throws(() => new IndexEngine({ ...good, graph: { listNodes() {}, listEdges() {} } }), invalid, 'graph without getNode');
  assert.throws(() => new IndexEngine({ ...good, embedding: { embed() {} } }), invalid, 'embedding without status');
  assert.throws(() => new IndexEngine({ ...good, switches: { isEnabled: 'yes' } }), invalid);
  assert.throws(() => new IndexEngine({ ...good, contentFs: {} }), invalid);
  assert.doesNotThrow(() => new IndexEngine(good));
});

test('upsert rejects malformed documents before touching either derived table, then accepts minimal valid docs', async (t) => {
  const { index, store } = await boot(t);
  const counts = () => ({
    docs: store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n,
    fts: store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n,
  });
  const base = () => doc('v1', 'valid text body');
  const withoutText = base();
  delete withoutText.text;
  const cases = [
    ['null', null], ['array', []], ['string', 'doc'], ['number', 1], ['date', new Date()],
    ['unknown field', { ...base(), bogus: true }],
    ['nodeId empty', { ...base(), nodeId: '' }], ['nodeId blank', { ...base(), nodeId: '   ' }], ['nodeId number', { ...base(), nodeId: 7 }],
    ['typeId empty', { ...base(), typeId: '' }], ['typeId number', { ...base(), typeId: 7 }],
    ['schemaVersion zero', { ...base(), schemaVersion: 0 }], ['schemaVersion negative', { ...base(), schemaVersion: -1 }],
    ['schemaVersion fraction', { ...base(), schemaVersion: 1.5 }], ['schemaVersion string', { ...base(), schemaVersion: '1' }],
    ['schemaVersion NaN', { ...base(), schemaVersion: NaN }],
    ['state empty', { ...base(), state: '' }], ['state number', { ...base(), state: 1 }],
    ['text empty', { ...base(), text: '' }], ['text blank', { ...base(), text: '  \n ' }], ['text number', { ...base(), text: 7 }],
    ['text missing', withoutText],
    ['title number', { ...base(), title: 42 }], ['theme array', { ...base(), theme: [] }],
    ['scope object', { ...base(), scope: {} }], ['environment number', { ...base(), environment: 5 }],
    ['tags string', { ...base(), tags: 'windows' }], ['tags null', { ...base(), tags: null }],
    ['tags number item', { ...base(), tags: [1] }], ['tags empty item', { ...base(), tags: [''] }], ['tags null item', { ...base(), tags: [null] }],
    ['validFrom garbage', { ...base(), validFrom: 'not-a-date' }], ['validUntil garbage', { ...base(), validUntil: 'not-a-date' }],
    ['updatedAt garbage', { ...base(), updatedAt: 'not-a-date' }],
  ];
  for (const [label, input] of cases) {
    assert.throws(() => index.upsert(input), invalid, label);
    assert.deepEqual(counts(), { docs: 0, fts: 0 }, label + ' must not leave rows behind');
  }

  const deduped = index.upsert(doc('ok1', 'alpha beta body', { tags: ['t1', 't1', 't2'] }));
  assert.deepEqual(Object.keys(deduped).sort(), ['dimension', 'modelId', 'nodeId', 'terms', 'vector']);
  assert.equal(deduped.nodeId, 'ok1');
  assert.equal(deduped.vector, true);
  assert.equal(deduped.modelId, 'engram-hash-ngram-v1');
  assert.equal(deduped.dimension, 256);
  assert.ok(deduped.terms > 0);
  assert.equal(store.get('SELECT tags_json FROM engram_index_docs WHERE node_id = ?', 'ok1').tags_json, '["t1","t2"]');
  const minimal = index.upsert({ nodeId: 'min', typeId: 'memory.fact', schemaVersion: 1, state: 'active', text: 'minimal only text' });
  assert.equal(minimal.vector, true);
  const row = store.get('SELECT * FROM engram_index_docs WHERE node_id = ?', 'min');
  assert.equal(row.title, '');
  assert.equal(row.tags_json, '[]');
  assert.equal(row.theme, null);
  assert.equal(row.scope, null);
  assert.equal(row.environment, null);
  assert.equal(row.valid_from, null);
  assert.equal(row.valid_until, null);
  assert.equal(Number.isNaN(Date.parse(row.updated_at)), false, 'updatedAt defaults to now');
  assert.equal(typeof row.indexed_at, 'string');
  index.upsert(doc('tz', 'timezone normalisation', { validFrom: '2026-12-22T08:00:00+08:00', validUntil: '2026-12-23', updatedAt: '2026-12-22T08:00:00+08:00' }));
  const tz = store.get('SELECT valid_from, valid_until, updated_at FROM engram_index_docs WHERE node_id = ?', 'tz');
  assert.equal(tz.valid_from, '2026-12-22T00:00:00.000Z');
  assert.equal(tz.updated_at, '2026-12-22T00:00:00.000Z');
  assert.equal(tz.valid_until, '2026-12-23T00:00:00.000Z');

  let reads = 0;
  const input = { nodeId: 'getter', typeId: 'memory.fact', schemaVersion: 1, state: 'active' };
  Object.defineProperty(input, 'text', { enumerable: true, get() { reads += 1; return 'getter snapshot text'; } });
  index.upsert(input);
  assert.equal(reads, 1, 'a stateful document getter is read once into the snapshot');
});

test('upsert atomically replaces FTS tokens, doc columns and vectors for the same nodeId', async (t) => {
  const { index, store } = await boot(t);
  index.upsert(doc('r1', 'oldtoken alpha', { title: 'oldtitle', tags: ['oldtag'] }));
  index.upsert(doc('r1', 'oldtoken alpha', { title: 'oldtitle', tags: ['oldtag'] }));
  assert.equal(index.stats().total, 1);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 1);
  index.upsert(doc('r1', 'newtoken beta', { title: 'newtitle', tags: ['newtag'] }));
  assert.equal(index.stats().total, 1);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 1);
  assert.equal(index.searchLexical('oldtoken').length, 0, 'old text tokens removed');
  assert.equal(index.searchLexical('oldtitle').length, 0, 'old title tokens removed');
  assert.equal(index.searchLexical('oldtag').length, 0, 'old tag tokens removed');
  assert.ok(index.searchLexical('newtoken').some((item) => item.nodeId === 'r1'));
  assert.ok(index.searchLexical('newtitle').some((item) => item.nodeId === 'r1'));
  assert.ok(index.searchLexical('newtag').some((item) => item.nodeId === 'r1'));
  assert.deepEqual(ids(index.searchLexical('newtoken', { tags: ['newtag'] })), ['r1']);
  assert.equal(index.searchLexical('newtoken', { tags: ['oldtag'] }).length, 0);
  assert.equal(index.searchSemantic('newtoken beta').candidates.some((item) => item.nodeId === 'r1'), true);
  // A token-less replacement drops the FTS row but keeps the doc row and the vector.
  index.upsert(doc('r1', '!!! ???'));
  assert.equal(index.searchLexical('newtoken').length, 0);
  assert.equal(index.stats().total, 1);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 0);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs WHERE node_id = ? AND vector IS NOT NULL', 'r1').n, 1);
});

test('FTS5 special-character and operator queries are quoted/parameterized and never leak syntax errors', async (t) => {
  const { index } = await boot(t);
  index.upsert(doc('s1', 'alpha beta gamma'));
  index.upsert(doc('s2', 'quote "double" and \'single\' plus star* and (paren) colon: dash-word'));
  const queries = [
    '"', "'", '*', '***', '(', ')', ':', '-', '^', '--', 'NEAR', 'AND', 'OR', 'NOT',
    'alpha AND beta', 'alpha OR beta', 'NEAR/3 alpha', 'alpha*', '(alpha):beta', '^alpha', '-alpha',
    'alpha:beta', '{alpha}', 'a"b', 'alpha NOT beta', 'beta NEAR alpha',
  ];
  for (const q of queries) {
    const result = index.searchLexical(q);
    assert.ok(Array.isArray(result), 'query ' + JSON.stringify(q));
    assert.ok(result.every(isTriple), 'query ' + JSON.stringify(q) + ' returns CandidateRef triples');
  }
  assert.ok(index.searchLexical('alpha AND beta').some((item) => item.nodeId === 's1'));
  assert.ok(index.searchLexical('alpha OR beta').some((item) => item.nodeId === 's1'));
  assert.ok(index.searchLexical('"alpha beta"').some((item) => item.nodeId === 's1'));
  assert.ok(index.searchLexical('alpha*').some((item) => item.nodeId === 's1'));
  assert.ok(index.searchLexical('quote').some((item) => item.nodeId === 's2'));
  assert.ok(index.searchLexical('single star paren colon dash word').some((item) => item.nodeId === 's2'));
  assert.deepEqual(index.searchLexical('!!!'), []);
  assert.deepEqual(index.searchLexical('   。。。   '), []);
  assert.throws(() => index.searchLexical('   '), invalid);
  assert.throws(() => index.searchLexical(42), invalid);
  assert.throws(() => index.searchLexical(null), invalid);
});

test('Chinese bigrams, English words and NFKC/case folding all match the same derived FTS token stream', async (t) => {
  const { index } = await boot(t);
  index.upsert(doc('zh', '关闭句柄后再删除临时目录 Windows 句柄清理 ＡＢＣ'));
  index.upsert(doc('en', 'The weather is sunny and the cat sleeps'));
  const zh = index.searchLexical('关闭句柄');
  assert.equal(zh[0].nodeId, 'zh');
  assert.equal(zh.some((item) => item.nodeId === 'en'), false);
  assert.ok(index.searchLexical('临时目录').some((item) => item.nodeId === 'zh'));
  assert.ok(index.searchLexical('句柄').some((item) => item.nodeId === 'zh'));
  for (const q of ['windows', 'WINDOWS', 'Windows']) assert.ok(index.searchLexical(q).some((item) => item.nodeId === 'zh'), q);
  assert.ok(index.searchLexical('abc').some((item) => item.nodeId === 'zh'), 'full-width ABC is NFKC folded in the doc');
  assert.ok(index.searchLexical('weather').some((item) => item.nodeId === 'en'));
  assert.equal(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'en'), false);
});

test('searchLexical honors BM25 match sets, limit and bounded lexical scores', async (t) => {
  const { index } = await boot(t);
  index.upsert(doc('d1', 'apple banana cherry'));
  index.upsert(doc('d2', 'banana smoothie'));
  index.upsert(doc('d3', 'zebra stripes'));
  const all = index.searchLexical('apple banana');
  assert.deepEqual(ids(all), ['d1', 'd2']);
  assert.ok(all.every((item) => item.reason === 'lexical' && item.score > 0 && item.score <= 1));
  assert.ok(all.every(isTriple));
  const limited = index.searchLexical('apple banana', { limit: 1 });
  assert.equal(limited.length, 1);
  assert.deepEqual(limited[0], all[0]);
  assert.equal(index.searchLexical('banana', { limit: 1 }).length, 1);
  assert.equal(index.searchLexical('nonexistentterm').length, 0);
});

test('[REGRESSION] searchLexical candidate scores are inverted relative to BM25 result order', async (t) => {
  const { index } = await boot(t);
  index.upsert(doc('d1', 'apple apple apple banana'));
  index.upsert(doc('d2', 'apple'));
  const results = index.searchLexical('apple banana');
  assert.deepEqual(results.map((item) => item.nodeId), ['d1', 'd2'], 'BM25 places the stronger two-term document first');
  assert.ok(
    results[0].score >= results[1].score,
    'better-ranked BM25 candidate carries a lower score: ' + results[0].score + ' < ' + results[1].score,
  );
});

test('filters (typeIds/states/scope/environment/tags/updatedAfter/asOf) narrow lexical, semantic and fused search', async (t) => {
  const { index } = await boot(t);
  const A = doc('fa', 'sharedfilter alpha entry', {
    typeId: 'memory.fact', state: 'active', tags: ['windows', 'temp'], scope: 'global', environment: 'win',
    updatedAt: '2026-12-20T00:00:00.000Z', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-12-21T00:00:00.000Z',
  });
  const B = doc('fb', 'sharedfilter beta entry', {
    typeId: 'experience.lesson', state: 'draft', tags: ['windows'], scope: 'project', environment: 'linux',
    updatedAt: '2026-12-22T00:00:00.000Z', validFrom: '2026-12-15T00:00:00.000Z', validUntil: '2026-12-30T00:00:00.000Z',
  });
  const C = doc('fc', 'sharedfilter gamma entry', {
    typeId: 'memory.fact', state: 'active', tags: ['temp', 'extra'], scope: 'project', environment: 'win',
    updatedAt: '2026-12-23T00:00:00.000Z', validFrom: '2026-12-22T00:00:00.000Z',
  });
  for (const item of [C, A, B]) index.upsert(item);
  const lex = (opts) => ids(index.searchLexical('sharedfilter', opts));
  const sem = (opts) => ids(index.searchSemantic('sharedfilter', opts).candidates);
  const fused = (opts) => ids(index.search('sharedfilter', opts).candidates);

  assert.deepEqual(lex(), ['fa', 'fb', 'fc'], 'lexical has no implicit state filter');
  assert.deepEqual(lex({ states: ['active'] }), ['fa', 'fc']);
  assert.deepEqual(lex({ states: ['draft'] }), ['fb']);
  assert.deepEqual(lex({ states: [] }), []);
  assert.deepEqual(lex({ typeIds: ['experience.lesson'] }), ['fb']);
  assert.deepEqual(lex({ typeIds: [] }), []);
  assert.deepEqual(lex({ tags: ['windows'] }), ['fa', 'fb']);
  assert.deepEqual(lex({ tags: ['windows', 'temp'] }), ['fa']);
  assert.deepEqual(lex({ tags: ['temp'] }), ['fa', 'fc']);
  assert.deepEqual(lex({ tags: [] }), ['fa', 'fb', 'fc'], 'an empty tag list imposes no constraint');
  assert.deepEqual(lex({ scope: 'project' }), ['fb', 'fc']);
  assert.deepEqual(lex({ scope: 'missing' }), []);
  assert.deepEqual(lex({ environment: 'linux' }), ['fb']);
  assert.deepEqual(lex({ environment: 'win' }), ['fa', 'fc']);
  assert.deepEqual(lex({ updatedAfter: '2026-12-21T00:00:00.000Z' }), ['fb', 'fc']);
  assert.deepEqual(lex({ updatedAfter: '2026-12-24T00:00:00.000Z' }), []);
  assert.deepEqual(lex({ asOf: '2026-12-10T00:00:00.000Z' }), ['fa']);
  assert.deepEqual(lex({ asOf: '2026-12-21T00:00:00.000Z' }), ['fb'], 'asOf equals validUntil is already expired (half-open)');
  assert.deepEqual(lex({ asOf: '2026-12-22T00:00:00.000Z' }), ['fb', 'fc'], 'asOf equals validFrom is effective');
  assert.deepEqual(lex({ asOf: '2026-12-30T00:00:00.000Z' }), ['fc']);
  assert.deepEqual(lex({ asOf: '2026-12-31T00:00:00.000Z' }), ['fc']);
  assert.deepEqual(lex({ asOf: '2025-12-31T00:00:00.000Z' }), []);
  assert.deepEqual(lex({ states: ['active'], tags: ['temp'], scope: 'project' }), ['fc']);
  assert.deepEqual(lex({ typeIds: ['memory.fact'], environment: 'win' }), ['fa', 'fc']);

  assert.deepEqual(sem(), ['fa', 'fb', 'fc'], 'semantic has no implicit state filter either');
  assert.deepEqual(sem({ states: ['draft'] }), ['fb']);
  assert.deepEqual(sem({ tags: ['temp'] }), ['fa', 'fc']);
  assert.deepEqual(sem({ scope: 'project' }), ['fb', 'fc']);
  assert.deepEqual(sem({ typeIds: ['memory.fact'] }), ['fa', 'fc']);
  assert.deepEqual(sem({ environment: 'linux' }), ['fb']);
  assert.deepEqual(sem({ asOf: '2026-12-10T00:00:00.000Z' }), ['fa']);
  assert.deepEqual(sem({ updatedAfter: '2026-12-21T00:00:00.000Z' }), ['fb', 'fc']);

  assert.deepEqual(fused(), ['fa', 'fc'], 'fused search defaults to active and candidate (no candidate fixture here)');
  assert.deepEqual(fused({ states: ['draft'] }), ['fb']);
  assert.deepEqual(fused({ states: ['active', 'draft'] }), ['fa', 'fb', 'fc']);
  assert.deepEqual(fused({ tags: ['windows', 'temp'] }), ['fa']);
  assert.deepEqual(fused({ scope: 'project', states: ['active'] }), ['fc']);
  assert.deepEqual(fused({ typeIds: ['experience.lesson'], states: ['active', 'draft'] }), ['fb']);
});

test('invalid filter, limit, minScore and expand options throw INDEX_INVALID without mutating the index', async (t) => {
  const { index } = await boot(t);
  for (const item of [M1, E1]) index.upsert(item);
  const badOptions = [
    ['non-object', null], ['array options', []], ['string options', 'x'],
    ['unknown key', { bogus: 1 }], ['typeIds string', { typeIds: 'memory.fact' }], ['typeIds number item', { typeIds: [1] }],
    ['states empty item', { states: [''] }], ['states null item', { states: [null] }], ['states string', { states: 'active' }],
    ['scope empty', { scope: '' }], ['scope blank', { scope: '  ' }], ['environment number', { environment: 5 }],
    ['tags string', { tags: 'windows' }], ['tags number item', { tags: [2] }],
    ['updatedAfter garbage', { updatedAfter: 'not-a-date' }], ['asOf garbage', { asOf: 'not-a-date' }],
    ['limit zero', { limit: 0 }], ['limit 101', { limit: 101 }], ['limit fraction', { limit: 1.5 }], ['limit string', { limit: '5' }],
  ];
  for (const [label, opts] of badOptions) {
    assert.throws(() => index.searchLexical('关闭句柄', opts), invalid, 'searchLexical ' + label);
    assert.throws(() => index.search('关闭句柄', opts), invalid, 'search ' + label);
    assert.throws(() => index.searchSemantic('关闭句柄', opts), invalid, 'searchSemantic ' + label);
  }
  for (const badScore of [-0.01, 1.01, NaN, Infinity, '0.5', null, true]) {
    assert.throws(() => index.searchSemantic('关闭句柄', { minScore: badScore }), invalid, 'searchSemantic minScore ' + String(badScore));
    assert.throws(() => index.search('关闭句柄', { minScore: badScore }), invalid, 'search minScore ' + String(badScore));
  }
  assert.throws(() => index.searchLexical('x', { minScore: 0.5 }), invalid, 'lexical does not take minScore');
  assert.throws(() => index.searchSemantic('x', { expand: true }), invalid, 'semantic does not take expand');
  assert.throws(() => index.search('x', { expand: 'yes' }), invalid);
  assert.throws(() => index.expandNeighbors([], { minScore: 0.5 }), invalid);
  assert.throws(() => index.expandNeighbors([], { bogus: 1 }), invalid);
  assert.throws(() => index.expandNeighbors([], { limit: 0 }), invalid);
  assert.throws(() => index.expandNeighbors([], { limit: 101 }), invalid);
  assert.throws(() => index.expandNeighbors([], { states: 'active' }), invalid);
  assert.equal(index.stats().total, 2);
  assert.ok(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'm1'));
  assert.equal(index.search('关闭句柄', { states: ['missing'] }).candidates.length, 0);
});

test('searchSemantic uses cosine over the current namespace, sorts deterministically, and honors limit and minScore', async (t) => {
  const provider = {
    id: 'fixed-a', dimension: 8,
    embed(text) {
      if (text.includes('alpha')) return [1, 0, 0, 0, 0, 0, 0, 0];
      if (text.includes('beta')) return [0.6, 0.8, 0, 0, 0, 0, 0, 0];
      if (text.includes('tie')) return [0, 1, 0, 0, 0, 0, 0, 0];
      return [0, 0, 1, 0, 0, 0, 0, 0];
    },
  };
  const { index } = await boot(t, { provider });
  index.upsert(doc('dA', 'alpha document body'));
  index.upsert(doc('dB', 'beta document body'));
  index.upsert(doc('dC', 'gamma document body'));
  const result = index.searchSemantic('alpha');
  assert.equal(result.status, 'ok');
  assert.deepEqual(Object.keys(result).sort(), ['candidates', 'dimension', 'modelId', 'status']);
  assert.equal(result.modelId, 'fixed-a');
  assert.equal(result.dimension, 8);
  assert.deepEqual(result.candidates.map((item) => item.nodeId), ['dA', 'dB']);
  assert.ok(closeTo(result.candidates[0].score, 1, 1e-6));
  assert.ok(closeTo(result.candidates[1].score, 0.6, 1e-6));
  assert.equal(result.candidates.every((item) => item.reason === 'semantic' && isTriple(item)), true);
  assert.deepEqual(ids(index.searchSemantic('alpha', { limit: 1 }).candidates), ['dA']);
  assert.deepEqual(ids(index.searchSemantic('alpha', { minScore: 0.9 }).candidates), ['dA']);
  assert.deepEqual(ids(index.searchSemantic('alpha', { minScore: 0.61 }).candidates), ['dA']);
  assert.deepEqual(ids(index.searchSemantic('alpha', { minScore: 0.5 }).candidates), ['dA', 'dB']);
  const zeroFloor = index.searchSemantic('alpha', { minScore: 0 });
  assert.deepEqual(ids(zeroFloor.candidates), ['dA', 'dB', 'dC'], 'minScore 0 admits orthogonal (zero-cosine) docs');
  assert.equal(zeroFloor.candidates.find((item) => item.nodeId === 'dC').score, 0);
  assert.deepEqual(ids(index.searchSemantic('alpha').candidates), ['dA', 'dB'], 'default minScore 0.12 drops orthogonal docs');

  index.upsert(doc('tie3', 'tie three'));
  index.upsert(doc('tie1', 'tie one'));
  index.upsert(doc('tie2', 'tie two'));
  const tied = index.searchSemantic('tie');
  assert.deepEqual(tied.candidates.slice(0, 3).map((item) => item.nodeId), ['tie1', 'tie2', 'tie3'], 'equal cosine ties break by nodeId ascending');
  assert.ok(tied.candidates.slice(0, 3).every((item) => closeTo(item.score, 1, 1e-6)));
});

test('model vectors are isolated by modelId and dimension; rebuild re-embeds the current namespace', async (t) => {
  const providerA = {
    id: 'model-a', dimension: 8,
    embed(text) { return text.includes('beta') ? [0.6, 0.8, 0, 0, 0, 0, 0, 0] : [1, 0, 0, 0, 0, 0, 0, 0]; },
  };
  const { index, store, graph, switches, root } = await boot(t, { provider: providerA });
  graph.createNode({ id: 'na', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'alpha namespace doc' } });
  graph.createNode({ id: 'nb', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'beta namespace doc' } });
  assert.deepEqual(index.rebuild(), { indexed: 2, vectors: 2 });
  assert.equal(index.stats().embedding.modelId, 'model-a');
  assert.equal(index.stats().vectorsReady, 2);
  const hitA = index.searchSemantic('alpha');
  assert.equal(hitA.modelId, 'model-a');
  assert.equal(hitA.dimension, 8);
  assert.deepEqual(ids(hitA.candidates), ['na', 'nb']);

  const embB = new EmbeddingLocal({ switches: allOn, provider: { id: 'model-b', dimension: 8, embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; } } });
  const engineB = new IndexEngine({ store, graph, embedding: embB, switches, contentFs: { dataRoot: root } });
  assert.equal(engineB.stats().total, 2);
  assert.equal(engineB.stats().vectorsReady, 0);
  assert.equal(engineB.stats().embedding.modelId, 'model-b');
  const before = engineB.searchSemantic('alpha');
  assert.equal(before.status, 'ok');
  assert.deepEqual(before.candidates, [], 'old namespace vectors are ignored, not guessed');
  assert.equal(engineB.upsert(doc('nb2', 'alpha namespace extra')).vector, true);
  assert.deepEqual(ids(engineB.searchSemantic('anything').candidates), ['nb2']);
  assert.equal(engineB.stats().vectorsReady, 1);
  assert.deepEqual(ids(index.searchSemantic('alpha').candidates), ['na', 'nb'], 'the old engine still reads only its own namespace');
  assert.deepEqual(engineB.rebuild(), { indexed: 2, vectors: 2 });
  assert.deepEqual(ids(engineB.searchSemantic('alpha').candidates), ['na', 'nb']);
  assert.equal(engineB.stats().vectorsReady, 2);
  assert.deepEqual(index.searchSemantic('alpha').candidates, []);
  store.run("UPDATE engram_index_docs SET dimension = 16 WHERE node_id = 'na'");
  assert.deepEqual(ids(engineB.searchSemantic('alpha').candidates), ['nb'], 'same modelId with a different dimension is a different namespace');
  assert.equal(engineB.stats().vectorsReady, 1);
});

test('semantic pause never falls back to lexical; provider failure modes surface as paused results', async (t) => {
  {
    const { index, switches } = await boot(t);
    index.upsert(M1);
    switches.setEnabled('retrieval.embedding', false);
    const paused = index.search('关闭句柄 临时目录');
    assert.equal(paused.status, 'paused');
    assert.equal(paused.code, 'EMBEDDING_DISABLED');
    assert.equal(paused.candidates.length, 0);
    assert.match(paused.reason, /disabled/);
    assert.deepEqual(Object.keys(paused).sort(), ['candidates', 'code', 'reason', 'status']);
    const sem = index.searchSemantic('关闭句柄 临时目录');
    assert.equal(sem.status, 'paused');
    assert.equal(sem.code, 'EMBEDDING_DISABLED');
    assert.deepEqual(sem.candidates, []);
    assert.ok(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'm1'), 'explicit lexical search stays available');
    switches.setEnabled('retrieval.embedding', true);
    assert.equal(index.search('关闭句柄 临时目录').status, 'ok');
  }
  {
    let calls = 0;
    const provider = { id: 'missing-local-model', dimension: 8, available: false, reason: 'no model weights installed', embed() { calls += 1; return new Array(8).fill(1); } };
    const { index } = await boot(t, { provider });
    const written = index.upsert(M1);
    assert.equal(written.vector, false);
    assert.equal(written.modelId, null);
    assert.equal(written.dimension, null);
    const stats = index.stats();
    assert.equal(stats.vectorsReady, 0);
    assert.equal(stats.embedding.available, false);
    assert.equal(stats.embedding.code, 'EMBEDDING_UNAVAILABLE');
    const paused = index.search('关闭句柄 临时目录');
    assert.equal(paused.status, 'paused');
    assert.equal(paused.code, 'EMBEDDING_UNAVAILABLE');
    assert.match(paused.reason, /model weights installed/);
    assert.deepEqual(paused.candidates, []);
    assert.equal(calls, 0, 'a provider marked unavailable is not executed');
    assert.ok(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'm1'));
  }
  {
    const provider = { id: 'boom-model', dimension: 8, embed() { throw new Error('boom during embed'); } };
    const { index } = await boot(t, { provider });
    assert.equal(index.upsert(M1).vector, false);
    assert.equal(index.stats().vectorsReady, 0);
    const paused = index.search('关闭句柄 临时目录');
    assert.equal(paused.status, 'paused');
    assert.equal(paused.code, 'EMBEDDING_UNAVAILABLE');
    assert.match(paused.reason, /boom during embed/);
    assert.deepEqual(paused.candidates, []);
    assert.ok(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'm1'));
  }
  {
    const provider = {
      id: 'query-fails', dimension: 8,
      embed(text) { if (text === '关闭句柄') throw new Error('query embed failed'); return [1, 0, 0, 0, 0, 0, 0, 0]; },
    };
    const { index } = await boot(t, { provider });
    assert.equal(index.upsert(M1).vector, true, 'document embedding still succeeded');
    const paused = index.search('关闭句柄');
    assert.equal(paused.status, 'paused');
    assert.equal(paused.code, 'EMBEDDING_UNAVAILABLE');
    assert.match(paused.reason, /query embed failed/);
    assert.deepEqual(paused.candidates, [], 'lexical would have matched, but automatic search must not fall back');
    assert.ok(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'm1'));
  }
});

test('search fuses semantic and lexical ranks with reciprocal-rank weights and returns only frozen triples', async (t) => {
  const provider = {
    id: 'rrf-model', dimension: 8,
    embed(text) {
      if (text === 'shared lexonly' || !text.includes('lexonly')) return [1, 0, 0, 0, 0, 0, 0, 0];
      return [0, 1, 0, 0, 0, 0, 0, 0];
    },
  };
  const { index } = await boot(t, { provider });
  index.upsert(doc('a-hybrid', 'shared term alpha'));
  index.upsert(doc('b-semonly', 'semanticonly word'));
  index.upsert(doc('c-lexonly', 'lexonly blob'));
  const query = 'shared lexonly';
  const sem = index.searchSemantic(query, { states: ['active'], limit: 10 });
  assert.equal(sem.status, 'ok');
  assert.deepEqual(sem.candidates.map((item) => item.nodeId), ['a-hybrid', 'b-semonly']);
  const lex = index.searchLexical(query, { states: ['active'], limit: 20 });
  assert.deepEqual(ids(lex), ['a-hybrid', 'c-lexonly']);
  const expected = new Map();
  sem.candidates.forEach((item, position) => expected.set(item.nodeId, { score: 1 / (61 + position), reason: 'semantic' }));
  lex.forEach((item, position) => {
    const current = expected.get(item.nodeId);
    if (current) { current.score += 1 / (61 + position); current.reason = 'hybrid'; }
    else expected.set(item.nodeId, { score: 1 / (61 + position), reason: 'lexical' });
  });
  const fused = index.search(query, { limit: 10 });
  assert.equal(fused.status, 'ok');
  assert.equal(fused.modelId, 'rrf-model');
  assert.equal(fused.dimension, 8);
  assert.deepEqual(Object.keys(fused).sort(), ['candidates', 'dimension', 'modelId', 'status']);
  assert.deepEqual(ids(fused.candidates), [...expected.keys()].sort());
  assert.equal(new Set(fused.candidates.map((item) => item.nodeId)).size, fused.candidates.length, 'no duplicate candidates');
  for (const item of fused.candidates) {
    const want = expected.get(item.nodeId);
    assert.ok(closeTo(item.score, want.score, 1e-12), item.nodeId + ' RRF score ' + item.score + ' vs ' + want.score);
    assert.equal(item.reason, want.reason, item.nodeId + ' reason');
    assert.ok(isTriple(item));
  }
  const reasonOf = new Map(fused.candidates.map((item) => [item.nodeId, item.reason]));
  assert.equal(reasonOf.get('a-hybrid'), 'hybrid');
  assert.equal(reasonOf.get('b-semonly'), 'semantic');
  assert.equal(reasonOf.get('c-lexonly'), 'lexical');
  const limited = index.search(query, { limit: 1 });
  assert.equal(limited.candidates.length, 1);
  assert.deepEqual(limited.candidates[0], fused.candidates[0]);
  assert.equal(limited.candidates[0].reason, 'hybrid');
  assert.equal(index.searchSemantic('共享').status, 'ok', 'sanity: semantic still works after fusion');
});

test('expandNeighbors walks exactly one bidirectional GAM layer, filters neighbours, and returns frozen triples', async (t) => {
  const { index, graph } = await boot(t);
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) graph.createNode({ id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'graphtext ' + id } });
  graph.addEdge({ fromId: 'a', toId: 'b', relation: 'points-to' });
  graph.addEdge({ fromId: 'c', toId: 'a', relation: 'incoming-link' });
  graph.addEdge({ fromId: 'b', toId: 'd', relation: 'second-hop' });
  graph.addEdge({ fromId: 'a', toId: 'e', relation: 'draft-link' });
  index.upsert(doc('a', 'graphtext a', { tags: ['keep'] }));
  index.upsert(doc('b', 'graphtext b', { tags: ['keep'] }));
  index.upsert(doc('c', 'graphtext c', { tags: ['other'] }));
  index.upsert(doc('d', 'graphtext d', { tags: ['keep'] }));
  index.upsert(doc('e', 'graphtext e', { state: 'draft', tags: ['keep'] }));
  index.upsert(doc('f', 'graphtext f', { tags: ['keep'] }));
  const seed = [{ nodeId: 'a', score: 0.8, reason: 'seed' }];
  const expanded = index.expandNeighbors(seed, { states: ['active'] });
  assert.deepEqual(expanded.map((item) => item.nodeId), ['a', 'b', 'c']);
  const by = new Map(expanded.map((item) => [item.nodeId, item]));
  assert.equal(by.get('a').score, 0.8);
  assert.equal(by.get('a').reason, 'seed');
  assert.equal(by.get('b').score, 0.4);
  assert.equal(by.get('b').reason, 'graph:points-to');
  assert.equal(by.get('c').score, 0.4);
  assert.equal(by.get('c').reason, 'graph:incoming-link');
  assert.equal(by.has('d'), false, 'second hop is not followed');
  assert.equal(by.has('e'), false, 'draft neighbour is filtered out');
  assert.equal(by.has('f'), false, 'unrelated indexed doc is not returned');
  assert.ok(expanded.every(isTriple));
  const withDraft = index.expandNeighbors(seed, { states: ['active', 'draft'] });
  assert.deepEqual(withDraft.map((item) => item.nodeId), ['a', 'b', 'c', 'e']);
  assert.equal(withDraft.find((item) => item.nodeId === 'e').reason, 'graph:draft-link');
  assert.equal(withDraft.find((item) => item.nodeId === 'e').score, 0.4);
  assert.deepEqual(ids(index.expandNeighbors(seed, { states: ['active'], tags: ['keep'] })), ['a', 'b']);
  assert.deepEqual(ids(index.expandNeighbors(seed, { states: ['active'], tags: ['other'] })), ['a', 'c'], 'the seed stays even when it fails the neighbour filter');
  assert.deepEqual(ids(index.expandNeighbors(seed, { scope: 'missing' })), ['a']);
  assert.deepEqual(index.expandNeighbors(seed, { limit: 2 }).map((item) => item.nodeId), ['a', 'b']);
  assert.deepEqual(index.expandNeighbors(seed, { limit: 1 }).map((item) => item.nodeId), ['a']);
  const duplicated = index.expandNeighbors([{ nodeId: 'a', score: 0.8 }, { nodeId: 'a', score: 0.2 }], { states: ['active'] });
  assert.equal(duplicated.filter((item) => item.nodeId === 'a').length, 1);
  assert.equal(duplicated[0].score, 0.8);
  const ghost = index.expandNeighbors([{ nodeId: 'ghost', score: 1 }], {});
  assert.deepEqual(ghost.map((item) => [item.nodeId, item.score, item.reason]), [['ghost', 1, 'candidate']]);
  assert.deepEqual(index.expandNeighbors([{ nodeId: 'a', score: 0.8 }], {}).map((item) => item.nodeId), ['a', 'b', 'c', 'e']);
  const extra = index.expandNeighbors([{ nodeId: 'a', score: 0.8, reason: 'xk', extra: { text: 'leak' } }], { states: ['active'] });
  assert.ok(extra.every(isTriple));
  assert.equal(Object.hasOwn(extra[0], 'extra'), false);
  for (const bad of [null, 'a', [null], [{}], [{ nodeId: '' }], [{ nodeId: 5 }]]) {
    assert.throws(() => index.expandNeighbors(bad, {}), invalid, JSON.stringify(bad));
  }
});

test('search expand:true adds one filtered graph layer on top of fused candidates', async (t) => {
  const { index, graph } = await boot(t);
  for (const id of ['s1', 's2', 's3', 's4']) graph.createNode({ id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: id } });
  graph.addEdge({ fromId: 's1', toId: 's2', relation: 'relates' });
  graph.addEdge({ fromId: 's3', toId: 's1', relation: 'back' });
  graph.addEdge({ fromId: 's2', toId: 's4', relation: 'far' });
  index.upsert(doc('s1', 'qwertyunique seed term', { tags: ['seed'] }));
  index.upsert(doc('s2', 'ocean waves sailing'));
  index.upsert(doc('s3', 'draft neighbour', { state: 'draft' }));
  index.upsert(doc('s4', 'far second hop'));
  const plain = index.search('qwertyunique');
  assert.equal(plain.status, 'ok');
  assert.deepEqual(plain.candidates.map((item) => item.nodeId), ['s1']);
  const seedScore = plain.candidates[0].score;
  const expanded = index.search('qwertyunique', { expand: true });
  assert.equal(expanded.status, 'ok');
  assert.deepEqual(expanded.candidates.map((item) => item.nodeId), ['s1', 's2']);
  assert.equal(expanded.candidates[0].reason, plain.candidates[0].reason);
  assert.equal(expanded.candidates[1].reason, 'graph:relates');
  assert.ok(closeTo(expanded.candidates[1].score, seedScore * 0.5, 1e-12));
  assert.ok(expanded.candidates.every(isTriple));
  const withDraft = index.search('qwertyunique', { expand: true, states: ['active', 'draft'] });
  assert.equal(withDraft.candidates.some((item) => item.nodeId === 's3' && item.reason === 'graph:back'), true);
  assert.equal(withDraft.candidates.some((item) => item.nodeId === 's4'), false, 'only one graph layer is expanded');
  const limited = index.search('qwertyunique', { expand: true, limit: 1 });
  assert.equal(limited.candidates.length, 1);
  assert.equal(limited.candidates[0].nodeId, 's1');
  assert.equal(index.search('qwertyunique', { expand: false }).candidates.length, 1);
});

test('rebuild recreates memory/experience/skill docs from GAM plus skill files and never writes GAM', async (t) => {
  const { index, graph, root, store } = await boot(t);
  index.upsert(doc('stale', 'stale doc that is not in GAM'));
  graph.createNode({ id: 'mem1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: '关闭句柄后再删除临时目录', title: '句柄清理', theme: 'storage', tags: ['windows'], scope: 'global', environment: 'win' } });
  graph.createNode({ id: 'exp1', typeId: 'experience.lesson', schemaVersion: 1, state: 'active', data: { text: 'Always write a failing test before fixing code', title: 'Test first', theme: 'testing', tags: ['testing'], conditions: ['ci'], kind: 'fact', scope: 'project' } });
  graph.createNode({ id: 'cand1', typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', data: { text: 'candidate only zebra phrase', title: 'candidate' } });
  graph.createNode({ id: 'draft1', typeId: 'experience.lesson', schemaVersion: 1, state: 'draft', data: { text: 'draft only quokka phrase', title: 'draft' } });
  graph.createNode({ id: 'v2', typeId: 'memory.fact', schemaVersion: 2, state: 'active', data: { text: 'version two skipword' } });
  graph.createNode({ id: 'other', typeId: 'other.type', schemaVersion: 1, state: 'active', data: { text: 'other type skipword' } });
  graph.createNode({ id: 'empty', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: {} });
  const revHash = 'a'.repeat(64);
  graph.createNode({ id: 'skill1', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: { name: 'Zanzibar skill', description: 'A skill about special phrases', whenToUse: 'for zanzibar', tags: ['skills'], revHash } });
  const dir = path.join(root, 'content', 'skills', 'skill1', revHash);
  fs.mkdirSync(dir, { recursive: true });
  const body = '---\nname: Zanzibar skill\n---\n\nUse the okapi companion phrase in the body.';
  fs.writeFileSync(path.join(dir, 'SKILL.md'), body);
  graph.createNode({ id: 'skillMissing', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: { name: 'Missing file skill', description: 'mentions capybara description', whenToUse: 'when capybara', tags: ['skills'], revHash: 'c'.repeat(64) } });
  graph.createNode({ id: 'skillNoHash', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: { name: 'No hash skill', description: 'plain description' } });
  graph.createNode({ id: 'skillEmpty', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: {} });
  const before = {
    nodes: store.get('SELECT COUNT(*) AS n FROM gam_nodes').n,
    revisions: store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n,
    outbox: store.get('SELECT COUNT(*) AS n FROM gam_outbox').n,
    mem1: JSON.stringify(graph.getNode('mem1')),
    exp1: JSON.stringify(graph.getNode('exp1')),
    skill1: JSON.stringify(graph.getNode('skill1')),
  };
  const rebuilt = index.rebuild();
  assert.deepEqual(rebuilt, { indexed: 7, vectors: 7 });
  assert.equal(index.stats().total, 7);
  assert.equal(index.stats().vectorsReady, 7);
  assert.deepEqual(store.all('SELECT node_id FROM engram_index_docs ORDER BY node_id').map((row) => row.node_id), ['cand1', 'draft1', 'exp1', 'mem1', 'skill1', 'skillMissing', 'skillNoHash']);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 7);
  assert.equal(index.searchLexical('stale').length, 0, 'stale docs not backed by GAM are cleared');
  assert.equal(index.stats().byType['memory.fact'], 2);
  assert.equal(index.stats().byType['experience.lesson'], 2);
  assert.equal(index.stats().byType['skill.entry'], 3);
  assert.deepEqual(index.stats().byState, { active: 5, candidate: 1, draft: 1 });
  assert.equal(index.searchLexical('okapi').some((item) => item.nodeId === 'skill1'), true, 'skill body from disk is indexed');
  assert.equal(index.searchLexical('zanzibar').some((item) => item.nodeId === 'skill1'), true);
  assert.equal(index.searchLexical('capybara').some((item) => item.nodeId === 'skillMissing'), true, 'missing skill file falls back to name/description');
  assert.equal(index.searchLexical('plain').some((item) => item.nodeId === 'skillNoHash'), true);
  const skillRow = store.get('SELECT title, text, tags_json, state, model_id, dimension FROM engram_index_docs WHERE node_id = ?', 'skill1');
  assert.equal(skillRow.title, 'Zanzibar skill');
  assert.equal(skillRow.tags_json, '["skills"]');
  assert.equal(skillRow.model_id, 'engram-hash-ngram-v1');
  assert.equal(skillRow.dimension, 256);
  assert.deepEqual(skillRow.text.split('\n'), ['Zanzibar skill', 'A skill about special phrases', 'for zanzibar', ...body.split('\n')]);
  assert.equal(index.searchLexical('skipword').length, 0, 'schema v2 / non-indexable / empty nodes are skipped');
  assert.equal(index.searchLexical('zebra').some((item) => item.nodeId === 'cand1'), true);
  assert.equal(index.search('candidate only zebra phrase').candidates.some((item) => item.nodeId === 'cand1'), true, 'candidate is included by the automatic active+candidate default');
  assert.equal(index.search('draft only quokka phrase').candidates.some((item) => item.nodeId === 'draft1'), false, 'draft is excluded by the automatic active+candidate default');
  assert.equal(index.search('candidate only zebra phrase', { states: ['candidate'] }).candidates.some((item) => item.nodeId === 'cand1'), true);
  assert.equal(index.searchLexical('关闭句柄', { environment: 'win' }).some((item) => item.nodeId === 'mem1'), true);
  assert.equal(index.searchLexical('关闭句柄', { environment: 'linux' }).length, 0);
  assert.equal(index.searchLexical('failing test', { scope: 'project' }).some((item) => item.nodeId === 'exp1'), true);
  assert.equal(index.searchLexical('ci', { tags: ['testing'], typeIds: ['experience.lesson'] }).some((item) => item.nodeId === 'exp1'), true);
  assert.equal(index.searchLexical('ci').some((item) => item.nodeId === 'exp1'), true, 'conditions join the derived text');
  assert.equal(index.searchLexical('fact').some((item) => item.nodeId === 'exp1'), true, 'kind joins the derived text');
  const expRow = store.get('SELECT title, theme, tags_json, scope, environment FROM engram_index_docs WHERE node_id = ?', 'exp1');
  assert.equal(expRow.title, 'Test first');
  assert.equal(expRow.theme, 'testing');
  assert.equal(expRow.scope, 'project');
  assert.equal(expRow.environment, null);
  assert.deepEqual(index.rebuild(), { indexed: 7, vectors: 7 }, 'rebuild is idempotent');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 7);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 7);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM gam_nodes').n, before.nodes, 'index writes never create GAM nodes');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n, before.revisions);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM gam_outbox').n, before.outbox);
  assert.equal(JSON.stringify(graph.getNode('mem1')), before.mem1);
  assert.equal(JSON.stringify(graph.getNode('exp1')), before.exp1);
  assert.equal(JSON.stringify(graph.getNode('skill1')), before.skill1);
  const ruleV2 = graph.createNode({ id: 'rule-v2-a3', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: { title: 'Allowed v2 rule title', text: 'FULLBODYEXCLUDED', scope: 'scope-v2', environment: 'env-v2', recall: { positions: ['topic-hit'], text: 'v2ruleallowedtoken' } } });
  const liveRule = index.syncNode(ruleV2.id);
  assert.equal(liveRule.status, 'ok');
  assert.equal(liveRule.action, 'indexed');
  assert.equal(store.get('SELECT text FROM engram_index_docs WHERE node_id = ?', ruleV2.id).text, 'Allowed v2 rule title\nv2ruleallowedtoken\nscope-v2\nenv-v2');
  assert.equal(index.searchLexical('v2ruleallowedtoken').some((item) => item.nodeId === ruleV2.id), true);
  assert.equal(index.searchLexical('FULLBODYEXCLUDED').length, 0);
  assert.equal(index.searchLexical('skipword').length, 0, 'the non-rule memory.fact@2 stays skipped');
});

test('rebuild with embedding unavailable still indexes lexically and leaves every vector null', async (t) => {
  const provider = { id: 'missing-local-model', dimension: 8, available: false, reason: 'no weights', embed() { throw new Error('must not run'); } };
  const { index, graph, store } = await boot(t, { provider });
  graph.createNode({ id: 'm1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: '关闭句柄后再删除临时目录', tags: ['windows'] } });
  graph.createNode({ id: 's1', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: { name: 'skill only name' } });
  assert.deepEqual(index.rebuild(), { indexed: 2, vectors: 0 });
  const rows = store.all('SELECT node_id, model_id, dimension, vector FROM engram_index_docs ORDER BY node_id');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.model_id === null && row.dimension === null && row.vector === null));
  assert.equal(index.stats().vectorsReady, 0);
  assert.equal(index.stats().total, 2);
  assert.ok(index.searchLexical('关闭句柄').some((item) => item.nodeId === 'm1'));
  const paused = index.search('关闭句柄');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.code, 'EMBEDDING_UNAVAILABLE');
});

test('rebuild is atomic: a malformed GAM node rolls back both derived tables and keeps old rows searchable', async (t) => {
  {
    const { index, graph, store } = await boot(t);
    index.upsert(doc('keep', 'keep this alpha searchable'));
    graph.createNode({ id: 'good', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'good node alpha' } });
    graph.createNode({ id: 'bad', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'bad node beta', tags: [1] } });
    const docsBefore = store.all('SELECT node_id FROM engram_index_docs ORDER BY node_id').map((row) => row.node_id);
    const ftsBefore = store.all('SELECT node_id FROM engram_index_fts ORDER BY node_id').map((row) => row.node_id);
    assert.throws(() => index.rebuild(), invalid);
    assert.deepEqual(store.all('SELECT node_id FROM engram_index_docs ORDER BY node_id').map((row) => row.node_id), docsBefore);
    assert.deepEqual(store.all('SELECT node_id FROM engram_index_fts ORDER BY node_id').map((row) => row.node_id), ftsBefore);
    assert.deepEqual(docsBefore, ['keep']);
    assert.equal(index.stats().total, 1);
    assert.ok(index.searchLexical('keep this alpha').some((item) => item.nodeId === 'keep'));
    assert.equal(index.searchLexical('good node alpha').some((item) => item.nodeId === 'good'), false, 'no partial rows survive the rollback');
    assert.equal(index.search('keep this alpha').status, 'ok');
  }
  {
    const { index, graph } = await boot(t);
    index.upsert(doc('keep2', 'keep second alpha'));
    graph.createNode({ id: 'badtitle', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'numeric title node', title: 42 } });
    assert.throws(() => index.rebuild(), invalid);
    assert.equal(index.stats().total, 1);
    assert.ok(index.searchLexical('keep second').some((item) => item.nodeId === 'keep2'));
  }
});

test('remove and clear clean both tables, return presence/count, leave GAM untouched and honor the switch', async (t) => {
  const { index, graph, store, switches } = await boot(t);
  graph.createNode({ id: 'm1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'gam source' } });
  index.upsert(M1);
  index.upsert(E1);
  assert.equal(index.remove('missing'), false);
  for (const bad of ['', '   ', 42, null, undefined, {}]) assert.throws(() => index.remove(bad), invalid, String(bad));
  assert.equal(index.remove('m1'), true);
  assert.equal(index.remove('m1'), false);
  assert.equal(index.stats().total, 1);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 1);
  assert.equal(index.searchLexical('关闭句柄').length, 0);
  assert.equal(index.searchLexical('failing test').some((item) => item.nodeId === 'e1'), true);
  assert.equal(index.clear(), 1);
  assert.equal(index.clear(), 0);
  assert.equal(index.stats().total, 0);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 0);
  assert.ok(graph.getNode('m1'), 'index operations never delete GAM nodes');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM gam_nodes').n, 1);
  index.upsert(M1);
  switches.setEnabled('retrieval.index', false);
  assert.throws(() => index.remove('m1'), disabled);
  assert.throws(() => index.clear(), disabled);
  assert.throws(() => index.upsert(M1), disabled);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 1, 'guarded operations must not mutate');
  switches.setEnabled('retrieval.index', true);
  assert.equal(index.remove('m1'), true);
  assert.equal(index.upsert(E1).nodeId, 'e1');
});

test('retrieval.index off guards every one of the nine operations before any mutation', async (t) => {
  const { index, switches, store } = await boot(t);
  index.upsert(M1);
  const counts = () => ({
    docs: store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n,
    fts: store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n,
  });
  const before = counts();
  switches.setEnabled('retrieval.index', false);
  const calls = [
    ['upsert', [E1]], ['remove', ['m1']], ['clear', []], ['rebuild', []],
    ['search', ['关闭句柄']], ['searchLexical', ['关闭句柄']], ['searchSemantic', ['关闭句柄']],
    ['expandNeighbors', [[{ nodeId: 'm1', score: 1 }]]], ['stats', []],
  ];
  for (const [method, args] of calls) assert.throws(() => index[method](...args), disabled, method);
  assert.deepEqual(counts(), before);
  switches.setEnabled('retrieval.index', true);
  assert.equal(index.stats().total, 1);
  assert.equal(index.upsert(E1).nodeId, 'e1');
});

test('stats partitions docs, counts only current-namespace vectors and mirrors embedding status', async (t) => {
  const { index, switches } = await boot(t);
  index.upsert(M1);
  index.upsert(E1);
  index.upsert(doc('d2', 'draft doc text', { state: 'draft' }));
  let stats = index.stats();
  assert.deepEqual(Object.keys(stats).sort(), ['byState', 'byType', 'embedding', 'total', 'vectorsReady']);
  assert.equal(stats.total, 3);
  assert.deepEqual(stats.byType, { 'memory.fact': 2, 'experience.lesson': 1 });
  assert.deepEqual(stats.byState, { active: 2, draft: 1 });
  assert.equal(stats.vectorsReady, 3);
  assert.equal(stats.embedding.available, true);
  assert.equal(stats.embedding.modelId, 'engram-hash-ngram-v1');
  assert.equal(stats.embedding.dimension, 256);
  switches.setEnabled('retrieval.embedding', false);
  stats = index.stats();
  assert.equal(stats.total, 3);
  assert.equal(stats.vectorsReady, 0);
  assert.equal(stats.embedding.available, false);
  assert.equal(stats.embedding.code, 'EMBEDDING_DISABLED');
  switches.setEnabled('retrieval.embedding', true);
  assert.equal(index.stats().vectorsReady, 3);
  index.remove('m1');
  stats = index.stats();
  assert.equal(stats.total, 2);
  assert.equal(stats.byType['memory.fact'], 1);
  assert.equal(stats.vectorsReady, 2);
});

test('[REGRESSION] stats drops docs whose typeId or state is __proto__ although total counts them', async (t) => {
  const { index } = await boot(t);
  index.upsert(doc('proto-type', 'proto type body text', { typeId: '__proto__', state: 'active' }));
  index.upsert(doc('proto-state', 'proto state body text', { typeId: 'memory.fact', state: '__proto__' }));
  const stats = index.stats();
  assert.equal(stats.total, 2);
  assert.equal(Object.hasOwn(stats.byType, '__proto__'), true, 'byType must own a __proto__ count; got ' + JSON.stringify(stats.byType));
  assert.equal(Object.getOwnPropertyDescriptor(stats.byType, '__proto__')?.value, 1);
  assert.equal(stats.byType['memory.fact'], 1);
  assert.equal(Object.hasOwn(stats.byState, '__proto__'), true, 'byState must own a __proto__ count; got ' + JSON.stringify(stats.byState));
  assert.equal(Object.getOwnPropertyDescriptor(stats.byState, '__proto__')?.value, 1);
  assert.equal(stats.byState.active, 1);
});

test('[REGRESSION] a NUL character in a lexical query leaks a raw sqlite error instead of a controlled result', async (t) => {
  const { index } = await boot(t);
  index.upsert(doc('nul-doc', 'alpha beta gamma'));
  for (const [label, run] of [
    ['searchLexical', () => index.searchLexical('alpha\u0000beta')],
    ['search', () => index.search('alpha\u0000beta')],
  ]) {
    let thrown;
    try { run(); } catch (error) { thrown = error; }
    assert.ok(
      thrown === undefined || thrown instanceof IndexEngineError,
      label + ' leaked a raw error: ' + (thrown && (thrown.name + ' ' + thrown.message)),
    );
  }
});

test('stateful option getters are read once into a snapshot by searchSemantic, expandNeighbors and search', async (t) => {
  const { index } = await boot(t);
  index.upsert(M1);
  let minScoreReads = 0;
  const semOpts = {};
  Object.defineProperty(semOpts, 'minScore', { enumerable: true, get() { minScoreReads += 1; return minScoreReads === 1 ? 0.5 : 0.9999; } });
  const sem = index.searchSemantic('关闭句柄 临时目录', semOpts);
  assert.equal(minScoreReads, 1);
  assert.equal(sem.status, 'ok');
  assert.ok(sem.candidates.length >= 1);

  let stateReads = 0;
  const exOpts = {};
  Object.defineProperty(exOpts, 'states', { enumerable: true, get() { stateReads += 1; return stateReads === 1 ? ['active'] : ['draft']; } });
  const ex = index.expandNeighbors([{ nodeId: 'm1', score: 0.5 }], exOpts);
  assert.equal(stateReads, 1);
  assert.ok(ex.some((item) => item.nodeId === 'm1'));

  let searchReads = 0;
  const searchOpts = {};
  Object.defineProperty(searchOpts, 'states', { enumerable: true, get() { searchReads += 1; return searchReads === 1 ? ['active'] : ['draft']; } });
  const fused = index.search('关闭句柄 临时目录', searchOpts);
  assert.equal(searchReads, 1);
  assert.equal(fused.status, 'ok');
  assert.ok(fused.candidates.some((item) => item.nodeId === 'm1'));
});
