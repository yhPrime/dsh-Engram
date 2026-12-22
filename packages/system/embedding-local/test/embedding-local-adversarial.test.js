// plan: K5a embedding-local adversarial coverage: frozen contract table, deterministic hash
// baseline (NFKC/case folding, dimension bounds, L2 normalization, frozen snapshots), multilingual
// lexical terms/feature weights, zero-vector degenerate inputs, provider failure shapes
// (wrong length, non-finite, throwing, unavailable), switch precedence, plugin registration
// idempotence/config errors and controlled EMBEDDING_* error codes. No src changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { EMBEDDING_LOCAL_CONTRACT, EMBEDDING_LOCAL_METHODS } from 'engram-contracts';
import {
  EmbeddingLocal, EmbeddingLocalError, EMBEDDING_LOCAL_SERVICE, EMBEDDING_SWITCHES,
  HASH_EMBEDDING_DIMENSION, HASH_EMBEDDING_MODEL_ID, HASH_EMBEDDING_PROVIDER,
  embeddingLocalPlugin, registerEmbeddingDefinition, hashEmbedding, cosineSimilarity,
  lexicalTerms, featureWeights, createHashEmbeddingProvider,
} from '../src/index.js';

const invalid = (error) => error instanceof EmbeddingLocalError && error.code === 'EMBEDDING_INVALID';
const unavailable = (error) => error instanceof EmbeddingLocalError && error.code === 'EMBEDDING_UNAVAILABLE';
const allOn = { isEnabled: () => true };
const allOff = { isEnabled: () => false };
const norm = (vector) => Math.sqrt(Array.from(vector).reduce((sum, value) => sum + value * value, 0));
const local = (provider, switches = allOn) => new EmbeddingLocal({ switches, provider });

async function boot(t, provider) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k5a-embed-adv-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin, provider === undefined ? {} : { provider }).whenReady();
  return { kernel, root, embedding: kernel.ctx.get(EMBEDDING_LOCAL_SERVICE), switches: kernel.ctx.get('featureSwitches') };
}

test('embedding contract freezes the four methods, built-in identity and switch metadata', () => {
  assert.deepEqual(EMBEDDING_LOCAL_CONTRACT, { id: 'engram.embedding.local', version: '1.0.0' });
  assert.ok(Object.isFrozen(EMBEDDING_LOCAL_CONTRACT));
  assert.equal(EMBEDDING_LOCAL_METHODS.length, 4);
  assert.deepEqual([...EMBEDDING_LOCAL_METHODS], ['embed', 'embedMany', 'similarity', 'status']);
  assert.ok(Object.isFrozen(EMBEDDING_LOCAL_METHODS));
  assert.throws(() => { EMBEDDING_LOCAL_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(
    Object.getOwnPropertyNames(EmbeddingLocal.prototype).sort(),
    ['constructor', ...EMBEDDING_LOCAL_METHODS].sort(),
    'EmbeddingLocal.prototype must expose exactly the frozen four-method contract',
  );
  for (const method of EMBEDDING_LOCAL_METHODS) assert.equal(typeof EmbeddingLocal.prototype[method], 'function', method);
  assert.equal(HASH_EMBEDDING_MODEL_ID, 'engram-hash-ngram-v1');
  assert.equal(HASH_EMBEDDING_DIMENSION, 256);
  assert.equal(HASH_EMBEDDING_PROVIDER.id, HASH_EMBEDDING_MODEL_ID);
  assert.equal(HASH_EMBEDDING_PROVIDER.dimension, HASH_EMBEDDING_DIMENSION);
  assert.ok(Object.isFrozen(HASH_EMBEDDING_PROVIDER));
  assert.equal(EMBEDDING_LOCAL_SERVICE, 'embeddingLocal');
  assert.equal(EMBEDDING_SWITCHES.length, 1);
  assert.equal(EMBEDDING_SWITCHES[0].id, 'retrieval.embedding');
  assert.equal(EMBEDDING_SWITCHES[0].owner, 'embedding-local');
  assert.equal(EMBEDDING_SWITCHES[0].default, true);
  assert.deepEqual(EMBEDDING_SWITCHES[0].effect, { frontend: 'controls.retrieval.embedding', backend: 'embedding-local.enabled' });
  assert.ok(Object.isFrozen(EMBEDDING_SWITCHES));
  assert.ok(Object.isFrozen(EMBEDDING_SWITCHES[0]));
  assert.ok(Object.isFrozen(EMBEDDING_SWITCHES[0].effect));
  assert.throws(() => { EMBEDDING_SWITCHES[0].owner = 'other'; }, TypeError);
});

test('built-in hash embedding is deterministic, case/NFKC/punctuation folded, unit-norm, finite and frozen', () => {
  const a = hashEmbedding('Close handles before removing temp directories');
  const b = hashEmbedding('Close handles before removing temp directories');
  assert.deepEqual([...a], [...b]);
  assert.notEqual(a, b, 'each call returns a fresh frozen snapshot');
  assert.equal(a.length, HASH_EMBEDDING_DIMENSION);
  assert.ok(Object.isFrozen(a));
  assert.ok(Math.abs(norm(a) - 1) < 1e-12, 'unit norm: ' + norm(a));
  assert.ok([...a].every(Number.isFinite));
  assert.ok([...a].some((value) => value !== 0));
  // NFKC folds full-width forms and whitespace/punctuation variants collapse to the same token stream.
  assert.deepEqual([...hashEmbedding('Ｈｅｌｌｏ　ＷＯＲＬＤ！')], [...hashEmbedding('hello world')]);
  assert.deepEqual([...hashEmbedding('CAFÉ')], [...hashEmbedding('café')]);
  assert.deepEqual([...hashEmbedding('hello, world!')], [...hashEmbedding('hello world')]);
  assert.notDeepEqual([...hashEmbedding('alpha')], [...hashEmbedding('beta')]);
  // Order is irrelevant (bag of features); repetition increases weight but keeps normalization.
  assert.deepEqual([...hashEmbedding('alpha beta')], [...hashEmbedding('beta alpha')]);
  assert.ok(Math.abs(norm(hashEmbedding('alpha alpha alpha')) - 1) < 1e-12);
});

test('hash dimension bounds are 8..4096 for both hashEmbedding and the provider factory', () => {
  assert.equal(hashEmbedding('x', 8).length, 8);
  assert.equal(hashEmbedding('x', 64).length, 64);
  assert.equal(hashEmbedding('x', 4096).length, 4096);
  assert.equal(hashEmbedding('x').length, HASH_EMBEDDING_DIMENSION);
  assert.ok(Math.abs(norm(hashEmbedding('x', 64)) - 1) < 1e-12);
  for (const bad of [7, 4097, 0, -8, 8.5, NaN, Infinity, '256', null, {}]) {
    assert.throws(() => hashEmbedding('x', bad), invalid, 'hashEmbedding dimension ' + String(bad));
    assert.throws(() => createHashEmbeddingProvider({ dimension: bad }), invalid, 'factory dimension ' + String(bad));
  }
  for (const bad of [42, null, undefined, {}, ['x'], new String('x')]) {
    assert.throws(() => hashEmbedding(bad), invalid, 'hashEmbedding text ' + String(bad));
  }
  const p = createHashEmbeddingProvider({ dimension: 64 });
  assert.equal(p.id, HASH_EMBEDDING_MODEL_ID);
  assert.equal(p.dimension, 64);
  assert.ok(Object.isFrozen(p));
  const v = p.embed('alpha beta');
  assert.equal(v.length, 64);
  assert.ok(Math.abs(norm(v) - 1) < 1e-12);
  assert.equal(createHashEmbeddingProvider().dimension, HASH_EMBEDDING_DIMENSION);
  assert.deepEqual([...createHashEmbeddingProvider().embed('same')], [...HASH_EMBEDDING_PROVIDER.embed('same')]);
});

test('lexicalTerms emits lower-cased words plus Chinese bigrams, deduplicated and quote-free for FTS5', () => {
  assert.deepEqual([...lexicalTerms('关闭句柄')].sort(), ['关闭', '闭句', '句柄'].sort());
  assert.deepEqual(lexicalTerms('句'), ['句'], 'a single CJK character is kept as-is');
  assert.deepEqual([...lexicalTerms('关闭句柄 Windows-11')].sort(), ['关闭', '闭句', '句柄', 'windows', '11'].sort());
  assert.deepEqual(lexicalTerms('apple apple, APPLE!'), ['apple']);
  assert.deepEqual(lexicalTerms('Ｗｉｎｄｏｗｓ'), ['windows'], 'NFKC + lower folding');
  assert.deepEqual(lexicalTerms('   !!! ... ？？'), []);
  assert.deepEqual(lexicalTerms(''), []);
  for (const bad of [undefined, null, 42, {}, ['x']]) assert.throws(() => lexicalTerms(bad), invalid, 'lexicalTerms ' + String(bad));
  for (const text of ['a"b', "a'b", 'alpha*beta', 'NEAR/3', 'a OR b', '关闭（句柄）:test', 'a\tb\nc']) {
    const terms = lexicalTerms(text);
    assert.ok(terms.length > 0, 'expected some terms from ' + JSON.stringify(text));
    for (const term of terms) assert.equal(/[\s"']/.test(term), false, 'FTS5-safe term: ' + JSON.stringify(term));
  }
});

test('featureWeights exposes the documented CJK and word/trigram weights and accumulates repeats', () => {
  const en = featureWeights('hello');
  assert.equal(en.get('w:hello'), 1);
  assert.equal(en.get('g:hel'), 0.25);
  assert.equal(en.get('g:ell'), 0.25);
  assert.equal(en.get('g:llo'), 0.25);
  assert.equal(en.size, 4);
  const repeated = featureWeights('apple apple');
  assert.equal(repeated.get('w:apple'), 2);
  assert.equal(repeated.get('g:app'), 0.5);
  const zh2 = featureWeights('关闭');
  assert.equal(zh2.get('u:关'), 0.25);
  assert.equal(zh2.get('u:闭'), 0.25);
  assert.equal(zh2.get('b:关闭'), 0.8);
  const zh3 = featureWeights('关闭句');
  assert.equal(zh3.get('b:关闭'), 0.8);
  assert.equal(zh3.get('b:闭句'), 0.8);
  assert.equal(zh3.get('t:关闭句'), 0.3);
  assert.equal(featureWeights('').size, 0);
});

test('cosineSimilarity and similarity stay in [-1,1], normalize provider magnitudes and return 0 for zeros', () => {
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  assert.equal(cosineSimilarity([2, 0], [5, 0]), 1);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0);
  assert.equal(cosineSimilarity([1, 0], [1]), 0, 'mismatched length');
  assert.equal(cosineSimilarity(null, [1]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  const provider = {
    id: 'vector-probe', dimension: 8,
    embed(text) {
      if (text === 'neg') return new Float32Array([-1, 0, 0, 0, 0, 0, 0, 0]);
      if (text === 'pos') return [3, 0, 0, 0, 0, 0, 0, 0];
      if (text === 'zero') return [0, 0, 0, 0, 0, 0, 0, 0];
      return [0, 1, 0, 0, 0, 0, 0, 0];
    },
  };
  const e = local(provider);
  assert.ok(Math.abs(e.similarity('pos', 'neg') + 1) < 1e-12);
  assert.ok(Math.abs(e.similarity('pos', 'pos') - 1) < 1e-12);
  assert.equal(e.similarity('zero', 'pos'), 0);
  assert.equal(e.similarity('other', 'pos'), 0);
  const out = e.embed('pos');
  assert.equal(Array.isArray(out.vector), true, 'typed-array provider output is copied into a plain frozen array');
  assert.ok(Object.isFrozen(out.vector));
  assert.deepEqual([...out.vector], [1, 0, 0, 0, 0, 0, 0, 0]);
  const neg = e.embed('neg');
  assert.equal(neg.vector[0], -1);
  assert.throws(() => e.similarity('pos', 42), invalid);
});

test('empty, whitespace-only and punctuation-only text yields a finite zero vector and zero similarity (never NaN)', () => {
  const e = new EmbeddingLocal({ switches: allOn });
  for (const text of ['', '   ', '!!!', '🙂', '。。。']) {
    const out = e.embed(text);
    assert.equal(out.vector.length, HASH_EMBEDDING_DIMENSION);
    assert.ok(out.vector.every((value) => value === 0 && Number.isFinite(value)), JSON.stringify(text));
    assert.equal(norm(out.vector), 0);
    assert.ok(Object.isFrozen(out.vector));
    assert.equal(e.similarity(text, 'hello'), 0);
  }
  assert.equal(hashEmbedding('').length, HASH_EMBEDDING_DIMENSION);
  assert.equal(cosineSimilarity(e.embed('').vector, e.embed('hello').vector), 0);
});

test('embed and embedMany validate text input and return frozen, model-stamped snapshots', () => {
  const e = new EmbeddingLocal({ switches: allOn });
  const out = e.embed('hello world');
  assert.deepEqual(Object.keys(out).sort(), ['dimension', 'modelId', 'vector']);
  assert.ok(Object.isFrozen(out));
  assert.ok(Object.isFrozen(out.vector));
  assert.equal(out.modelId, HASH_EMBEDDING_MODEL_ID);
  assert.equal(out.dimension, HASH_EMBEDDING_DIMENSION);
  for (const bad of [42, null, undefined, {}, ['x'], new String('x')]) {
    assert.throws(() => e.embed(bad), invalid, 'embed ' + String(bad));
  }
  assert.deepEqual(e.embedMany([]), []);
  const many = e.embedMany(['a', 'b', 'c']);
  assert.equal(many.length, 3);
  assert.ok(many.every((item) => item.vector.length === HASH_EMBEDDING_DIMENSION && Object.isFrozen(item.vector)));
  assert.throws(() => e.embedMany(['ok', 7]), invalid);
  assert.throws(() => e.embedMany('abc'), invalid);
  assert.throws(() => e.embedMany(null), invalid);
});

test('provider output validation rejects wrong length, non-finite, non-numeric and sparse results with EMBEDDING_UNAVAILABLE', () => {
  const badOutputs = [
    ['short array', () => [1, 2]],
    ['long array', () => new Array(9).fill(1)],
    ['NaN entry', () => new Array(8).fill(NaN)],
    ['Infinity entry', () => [Infinity, 0, 0, 0, 0, 0, 0, 0]],
    ['string entry', () => ['1', 0, 0, 0, 0, 0, 0, 0]],
    ['null entry', () => [null, 0, 0, 0, 0, 0, 0, 0]],
    ['sparse array', () => { const a = new Array(8); a[0] = 1; return a; }],
    ['number', () => 8],
    ['undefined', () => undefined],
    ['plain object', () => ({ length: 8 })],
  ];
  for (const [label, embed] of badOutputs) {
    const e = local({ id: 'bad-provider', dimension: 8, embed });
    assert.equal(e.status().available, true, label + ' status is determined by shape, not output');
    assert.throws(() => e.embed('x'), unavailable, label);
  }
});

test('a throwing or self-declared-unavailable provider surfaces EMBEDDING_UNAVAILABLE with reason and cause', () => {
  const boom = new Error('model exploded');
  let calls = 0;
  const thrower = local({ id: 'thrower', dimension: 8, embed() { calls += 1; throw boom; } });
  assert.equal(thrower.status().available, true);
  try {
    thrower.embed('x');
    assert.fail('expected a throw');
  } catch (error) {
    assert.ok(error instanceof EmbeddingLocalError);
    assert.equal(error.code, 'EMBEDDING_UNAVAILABLE');
    assert.match(error.message, /model exploded/);
    assert.equal(error.details.cause, boom);
    assert.equal(calls, 1);
  }
  const stringThrower = local({ id: 'string-thrower', dimension: 8, embed() { throw 'raw failure'; } });
  assert.throws(() => stringThrower.embed('x'), (error) => error instanceof EmbeddingLocalError && error.code === 'EMBEDDING_UNAVAILABLE' && /raw failure/.test(error.message));

  let offCalls = 0;
  const off = local({ id: 'missing-model', dimension: 16, available: false, reason: 'weights are missing', embed() { offCalls += 1; return new Array(16).fill(1); } });
  const status = off.status();
  assert.equal(status.available, false);
  assert.equal(status.code, 'EMBEDDING_UNAVAILABLE');
  assert.equal(status.modelId, 'missing-model');
  assert.equal(status.dimension, 16);
  assert.match(status.reason, /weights are missing/);
  assert.throws(() => off.embed('x'), unavailable);
  assert.throws(() => off.similarity('a', 'b'), unavailable);
  assert.equal(offCalls, 0, 'a provider marked unavailable is never executed');
  const offDefaultReason = local({ id: 'off', dimension: 16, available: false, embed() { return new Array(16).fill(1); } });
  assert.equal(offDefaultReason.status().reason, 'local embedding provider is unavailable');
});

test('malformed or missing providers are reported unavailable without throwing at construction', () => {
  const shapes = [
    null, {}, { id: 'x' }, { id: 'x', dimension: 8 },
    { dimension: 8, embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; } },
    { id: 5, dimension: 8, embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; } },
    { id: 'x', dimension: '8', embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; } },
    { id: 'x', dimension: 8, embed: 'not a function' },
    { id: 'x', dimension: 8.5, embed() { return new Array(8).fill(1); } },
  ];
  for (const provider of shapes) {
    const e = local(provider);
    const status = e.status();
    assert.equal(status.available, false, JSON.stringify(provider));
    assert.equal(status.code, 'EMBEDDING_UNAVAILABLE');
    assert.equal(typeof status.reason, 'string');
    assert.throws(() => e.embed('x'), unavailable);
    assert.throws(() => e.similarity('a', 'b'), unavailable);
  }
  const noId = local({ dimension: 8, embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; } });
  assert.equal(noId.status().modelId, null);
  assert.equal(noId.status().dimension, 8);
});

test('constructor validates switches and treats provider undefined as built-in, null as unavailable', () => {
  for (const bad of [null, {}, { isEnabled: 1 }, [], 'on']) {
    assert.throws(() => new EmbeddingLocal({ switches: bad, provider: undefined }), invalid, JSON.stringify(bad));
  }
  const builtIn = new EmbeddingLocal({ provider: undefined });
  assert.equal(builtIn.status().available, true);
  assert.equal(builtIn.status().modelId, HASH_EMBEDDING_MODEL_ID);
  assert.equal(new EmbeddingLocal().status().available, true, 'switches are optional for direct construction');
  const none = new EmbeddingLocal({ provider: null });
  assert.equal(none.status().available, false);
  assert.equal(none.status().code, 'EMBEDDING_UNAVAILABLE');
  const offAndMissing = local(null, allOff);
  assert.equal(offAndMissing.status().code, 'EMBEDDING_DISABLED', 'switch precedence over a missing provider');
  const err = new EmbeddingLocalError('EMBEDDING_INVALID', 'bad', { detail: 1 });
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'EmbeddingLocalError');
  assert.equal(err.code, 'EMBEDDING_INVALID');
  assert.equal(err.message, 'bad');
  assert.deepEqual(err.details, { detail: 1 });
  assert.equal(new EmbeddingLocalError('ONLY_CODE').message, 'ONLY_CODE');
});

test('retrieval.embedding off stops status and embed before provider execution, then re-enables cleanly', async (t) => {
  const calls = [];
  const provider = { id: 'spy-model', dimension: 8, embed(text) { calls.push(text); return [1, 0, 0, 0, 0, 0, 0, 0]; } };
  const { embedding, switches } = await boot(t, provider);
  assert.equal(switches.isEnabled('retrieval.embedding'), true);
  const snap = switches.snapshot().find((item) => item.id === 'retrieval.embedding');
  assert.equal(snap.owner, 'embedding-local');
  assert.equal(snap.default, true);
  assert.equal(snap.enabled, true);
  assert.deepEqual(snap.effect, { frontend: 'controls.retrieval.embedding', backend: 'embedding-local.enabled' });
  assert.equal(embedding.status().available, true);
  assert.equal(embedding.embed('first').modelId, 'spy-model');
  assert.deepEqual(calls, ['first']);

  switches.setEnabled('retrieval.embedding', false);
  const status = embedding.status();
  assert.equal(status.available, false);
  assert.equal(status.code, 'EMBEDDING_DISABLED');
  assert.equal(status.modelId, 'spy-model');
  assert.equal(status.dimension, 8);
  assert.match(status.reason, /disabled/);
  assert.throws(() => embedding.embed('blocked'), (error) => unavailable(error) && error.details.status.code === 'EMBEDDING_DISABLED');
  assert.throws(() => embedding.embedMany(['a', 'b']), unavailable);
  assert.throws(() => embedding.similarity('a', 'b'), unavailable);
  assert.equal(calls.length, 1, 'provider must not execute while the switch is off');
  switches.setEnabled('retrieval.embedding', true);
  assert.equal(embedding.status().available, true);
  assert.equal(embedding.embed('again').vector[0], 1);
  assert.deepEqual(calls, ['first', 'again']);
});

test('plugin registers retrieval.embedding idempotently, wires the service and rejects non-object config', async (t) => {
  assert.equal(embeddingLocalPlugin.name, 'embedding-local');
  assert.deepEqual(embeddingLocalPlugin.inject, ['featureSwitches']);
  assert.equal(typeof embeddingLocalPlugin.apply, 'function');
  const never = { register() { throw new Error('must not register invalid config'); }, isEnabled: () => true };
  for (const bad of [null, [], 'x', 42, true]) {
    assert.throws(() => embeddingLocalPlugin.apply({ featureSwitches: never }, bad), invalid, JSON.stringify(bad));
  }
  const recorded = [];
  let provided;
  const fakeSwitches = { register(entry) { recorded.push(entry); }, isEnabled: () => true };
  embeddingLocalPlugin.apply({ featureSwitches: fakeSwitches, provide(name, value) { provided = { name, value }; } }, undefined);
  assert.equal(provided.name, 'embeddingLocal');
  assert.ok(provided.value instanceof EmbeddingLocal);
  assert.deepEqual(recorded, [...EMBEDDING_SWITCHES]);
  assert.equal(provided.value.status().available, true);
  registerEmbeddingDefinition(fakeSwitches);
  assert.equal(recorded.length, 2);

  const { switches } = await boot(t);
  registerEmbeddingDefinition(switches);
  registerEmbeddingDefinition(switches);
  assert.equal(switches.snapshot().filter((item) => item.id === 'retrieval.embedding').length, 1);
  assert.equal(switches.snapshot().length, 1);
});
