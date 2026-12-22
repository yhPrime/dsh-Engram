import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { EmbeddingLocal, EmbeddingLocalError, HASH_EMBEDDING_DIMENSION, EMBEDDING_LOCAL_SERVICE, embeddingLocalPlugin, hashEmbedding, cosineSimilarity, lexicalTerms } from '../src/index.js';

async function boot(t, provider) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k5a-embed-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin, provider === undefined ? {} : { provider }).whenReady();
  return { kernel, root, embedding: kernel.ctx.get(EMBEDDING_LOCAL_SERVICE), switches: kernel.ctx.get('featureSwitches') };
}
function err(code) { return (error) => error instanceof EmbeddingLocalError && error.code === code; }

test('hash embedding is deterministic, normalized, frozen and uses 256 dimensions', async (t) => {
  const { embedding } = await boot(t);
  const status = embedding.status();
  assert.equal(status.available, true);
  assert.equal(status.modelId, 'engram-hash-ngram-v1');
  assert.equal(status.dimension, HASH_EMBEDDING_DIMENSION);
  const a = embedding.embed('Close handles before removing temp directories');
  const b = embedding.embed('Close handles before removing temp directories');
  assert.deepEqual([...a.vector], [...b.vector]);
  assert.equal(a.vector.length, HASH_EMBEDDING_DIMENSION);
  assert.equal(Object.isFrozen(a.vector), true);
  const norm = Math.sqrt(a.vector.reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(norm - 1) < 1e-10);
  const many = embedding.embedMany(['a concise note', 'b concise note']);
  assert.equal(many.length, 2);
  assert.equal(many[0].vector.length, HASH_EMBEDDING_DIMENSION);
  assert.equal(hashEmbedding('same text').length, HASH_EMBEDDING_DIMENSION);
});

test('similarity ranks related text above unrelated in English and Chinese', async (t) => {
  const { embedding } = await boot(t);
  const related = embedding.similarity('Close handles before removing temp directories', 'Windows file handle cleanup for temp dirs');
  const unrelated = embedding.similarity('Close handles before removing temp directories', 'The weather is sunny and the cat sleeps');
  const zhRelated = embedding.similarity('关闭句柄后再删除临时目录', 'Windows 关闭句柄 删除临时目录');
  const zhUnrelated = embedding.similarity('关闭句柄后再删除临时目录', '今天的天气很好，小猫在睡觉');
  assert.ok(related > 0.12, 'English related ' + related);
  assert.ok(unrelated < 0.05, 'English unrelated ' + unrelated);
  assert.ok(zhRelated > 0.5, 'Chinese related ' + zhRelated);
  assert.ok(zhUnrelated < 0.05, 'Chinese unrelated ' + zhUnrelated);
  assert.ok(related > unrelated);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0);
});

test('lexicalTerms supports words and Chinese bigrams without exposing punctuation', () => {
  const terms = lexicalTerms('关闭句柄后再删除临时目录 Windows handle cleanup!');
  for (const expected of ['关闭', '句柄', '临时', '目录', 'windows', 'handle', 'cleanup']) assert.ok(terms.includes(expected), expected);
  assert.equal(terms.includes('handle cleanup!'), false);
  assert.deepEqual(lexicalTerms('   !!!  '), []);
});

test('unavailable provider or missing provider pauses and never silently falls back', async (t) => {
  const unavailable = { id: 'missing-model', dimension: 16, available: false, reason: 'local model file missing', embed() { return [1, 0]; } };
  const { embedding } = await boot(t, unavailable);
  const status = embedding.status();
  assert.equal(status.available, false);
  assert.equal(status.code, 'EMBEDDING_UNAVAILABLE');
  assert.match(status.reason, /model file missing/);
  assert.throws(() => embedding.embed('anything'), err('EMBEDDING_UNAVAILABLE'));
  assert.throws(() => embedding.similarity('a', 'b'), err('EMBEDDING_UNAVAILABLE'));
  const missing = new EmbeddingLocal({ switches: { isEnabled: () => true }, provider: null });
  assert.equal(missing.status().available, false);
  assert.throws(() => missing.embed('x'), err('EMBEDDING_UNAVAILABLE'));
});

test('retrieval.embedding switch disables status and embed before provider execution', async (t) => {
  const { embedding, switches } = await boot(t);
  switches.setEnabled('retrieval.embedding', false);
  const status = embedding.status();
  assert.equal(status.available, false);
  assert.equal(status.code, 'EMBEDDING_DISABLED');
  assert.throws(() => embedding.embed('x'), err('EMBEDDING_UNAVAILABLE'));
  switches.setEnabled('retrieval.embedding', true);
  assert.equal(embedding.status().available, true);
});

test('provider output validation and malformed inputs fail with controlled errors', async (t) => {
  const bad = { id: 'bad', dimension: 16, embed() { return [1, 2]; } };
  const { embedding } = await boot(t, bad);
  assert.throws(() => embedding.embed('x'), err('EMBEDDING_UNAVAILABLE'));
  assert.throws(() => embedding.embed(42), err('EMBEDDING_INVALID'));
  assert.throws(() => embedding.embedMany('not array'), err('EMBEDDING_INVALID'));
  const throwing = new EmbeddingLocal({ switches: { isEnabled: () => true }, provider: { id: 't', dimension: 8, embed() { throw new Error('boom'); } } });
  assert.throws(() => throwing.embed('x'), err('EMBEDDING_UNAVAILABLE'));
  assert.throws(() => hashEmbedding('x', 2), err('EMBEDDING_INVALID'));
});

test('an injected provider with an invalid dimension or blank model id is reported unavailable', async (t) => {
  for (const provider of [
    { id: 'tiny', dimension: 4, embed() { return [1, 0, 0, 0]; } },
    { id: 'huge', dimension: 4097, embed() { return [1]; } },
    { id: '   ', dimension: 16, embed() { return Array(16).fill(0); } },
  ]) {
    const { embedding } = await boot(t, provider);
    assert.equal(embedding.status().available, false);
    assert.throws(() => embedding.embed('x'), err('EMBEDDING_UNAVAILABLE'));
  }
});
