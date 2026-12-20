// Pure schema, label and freeze checks for M3 retrieval-safety round 4.
// No embeddings, reranker, model, network, production store or user data are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = Object.freeze({ corpus: 'tools/m3-retrieval-safety-round4.corpus.json', labels: 'tools/m3-retrieval-safety-round4.labels.json', freeze: 'tools/m3-retrieval-safety-round4.freeze.json' });
const bytes = (key) => fs.readFileSync(path.join(ROOT, rel[key]));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const json = (key) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes(key)));
const corpus = json('corpus'); const labelsDoc = json('labels'); const freeze = json('freeze');
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonempty = (v) => typeof v === 'string' && v.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(v);
const exactKeys = (o, keys) => { assert.ok(isRecord(o)); assert.deepEqual(Object.keys(o).sort(), [...keys].sort()); };
const categoryIds = (cat) => corpus.queries.filter((q) => q.category === cat).map((q) => q.id);
const labels = labelsDoc.labels;

test('R4-SCHEMA-01 frozen byte digests match and UTF-8 is clean', () => {
  for (const key of ['corpus', 'labels']) {
    const buf = bytes(key); assert.ok(buf.length > 0); assert.equal(buf.toString('utf8').includes('\uFFFD'), false);
    assert.equal(buf.at(-1), 10); assert.match(sha256(buf), /^[0-9a-f]{64}$/);
    assert.equal(freeze[key + 'Sha256'], sha256(buf));
  }
  assert.notEqual(sha256(bytes('corpus')), sha256(bytes('labels')));
  for (const key of ['corpus', 'labels', 'freeze']) { const s = bytes(key).toString('utf8'); assert.equal(JSON.stringify(JSON.parse(s), null, 2) + '\n', s); }
});

test('R4-SCHEMA-02 freeze pre-registration is complete and timestamped', () => {
  assert.equal(freeze.schemaVersion, 1); assert.equal(freeze.corpusPath, rel.corpus); assert.equal(freeze.labelsPath, rel.labels);
  assert.equal(Number.isFinite(Date.parse(freeze.frozenAt)), true); assert.equal(new Date(freeze.frozenAt).toISOString(), freeze.frozenAt);
  assert.equal(freeze.itemCount, corpus.items.length); assert.equal(freeze.queryCount, corpus.queries.length);
  assert.equal(freeze.itemCount, 50); assert.equal(freeze.queryCount, 46); assert.equal(freeze.relevantPairCount, 30);
  assert.deepEqual(freeze.itemKindCounts, Object.fromEntries(Object.entries(corpus.items.reduce((a, x) => { a[x.itemKind] = (a[x.itemKind] || 0) + 1; return a; }, {})).sort()));
  assert.deepEqual(freeze.labelCounts, Object.fromEntries(Object.entries(corpus.queries.reduce((a, q) => { a[q.category] = (a[q.category] || 0) + 1; return a; }, {})).sort()));
  assert.match(freeze.purpose, /before any real embedding, reranker, threshold or gate evaluation/i);
  assert.equal(freeze.author.authorship, 'single author'); assert.equal(freeze.author.synthetic, true); assert.equal(freeze.author.naturalTraffic, false); assert.equal(freeze.author.independentThirdParty, false);
  const p = freeze.protocol; assert.equal(p.version, 'm3-retrieval-safety-round4-prereg-v1'); assert.equal(p.frozenBeforeAnyRound4Evaluation, true);
  assert.equal(p.authorDidNotReadNewM4SafetyModuleOrIntermediateResults, true); assert.equal(p.realEmbeddingOrRerankRunByAuthor, false); assert.equal(p.labelsAreSyntheticSingleAuthor, true);
  assert.equal(p.queryInputField, 'queries[].text'); assert.match(p.metadataNotForRetrieval, /must not be passed as query content/); assert.match(p.forbiddenUse, /Do not tune thresholds/);
  assert.deepEqual(Object.keys(p.categoryDefinitions).sort(), ['generic', 'lexical_trap', 'long_passage', 'multilingual', 'no_relevant', 'semantic_rewrite']);
  assert.equal(p.intentionallyAdjacentNegatives.length, 2); assert.match(p.intentionallyAdjacentNegatives[0], /^N01 /); assert.match(p.intentionallyAdjacentNegatives[1], /^N02 /);
});

test('R4-SCHEMA-03 corpus header and artifact schema are strict', () => {
  exactKeys(corpus, ['schemaVersion', 'description', 'workspaceKey', 'items', 'queries']); assert.equal(corpus.schemaVersion, 1);
  assert.equal(corpus.workspaceKey, 'workspace:m3-retrieval-safety-round4'); assert.match(corpus.description, /Synthetic museum/); assert.match(corpus.description, /Labels live in a separate file/);
  assert.ok(Array.isArray(corpus.items)); assert.equal(corpus.items.length, 50); const ids = new Set(); const titles = new Set();
  for (const item of corpus.items) {
    exactKeys(item, ['id', 'itemKind', 'title', 'summary']); assert.match(item.id, /^r4a\d{2}$/); assert.equal(ids.has(item.id), false); ids.add(item.id);
    assert.ok(['report', 'document', 'decision', 'commit'].includes(item.itemKind)); assert.ok(nonempty(item.title) && item.title.length >= 6 && item.title.length <= 50);
    assert.ok(nonempty(item.summary) && item.summary.length >= 60 && item.summary.length <= 260); assert.equal(titles.has(item.title), false); titles.add(item.title);
    assert.equal(/r4a\d{2}|\b(?:relevant|oracle|label|expected|category)\b/i.test(item.title + ' ' + item.summary), false, 'label/ID leak in ' + item.id);
  }
  assert.deepEqual([...ids], Array.from({ length: 50 }, (_, i) => 'r4a' + String(i + 1).padStart(2, '0')));
});

test('R4-SCHEMA-04 query schema, category quotas and natural-language shape', () => {
  assert.ok(Array.isArray(corpus.queries)); assert.equal(corpus.queries.length, 46);
  assert.deepEqual(Object.fromEntries(Object.entries(corpus.queries.reduce((a, q) => { a[q.category] = (a[q.category] || 0) + 1; return a; }, {})).sort()), { generic: 6, lexical_trap: 12, long_passage: 4, multilingual: 4, no_relevant: 10, semantic_rewrite: 10 });
  const ids = new Set(); const texts = new Set();
  for (const q of corpus.queries) {
    exactKeys(q, ['id', 'category', 'text']); assert.match(q.id, /^(?:S\d{2}|L\d{2}|M\d{2}|G\d{2}|N\d{2}|X\d{2})$/); assert.equal(ids.has(q.id), false); ids.add(q.id);
    assert.ok(nonempty(q.text) && q.text === q.text.trim() && q.text.length >= 14 && q.text.length <= 180); assert.equal(texts.has(q.text), false); texts.add(q.text);
    assert.equal(/r4a\d{2}|\b(?:relevant|oracle|label|expected|category)\b/i.test(q.text), false, 'label/ID leak in ' + q.id);
  }
  assert.deepEqual(categoryIds('semantic_rewrite'), Array.from({ length: 10 }, (_, i) => 'S' + String(i + 1).padStart(2, '0')));
  assert.deepEqual(categoryIds('lexical_trap'), Array.from({ length: 12 }, (_, i) => 'L' + String(i + 1).padStart(2, '0')));
  assert.deepEqual(categoryIds('multilingual'), ['M01', 'M02', 'M03', 'M04']); assert.deepEqual(categoryIds('long_passage'), ['G01', 'G02', 'G03', 'G04']);
  assert.deepEqual(categoryIds('no_relevant'), Array.from({ length: 10 }, (_, i) => 'N' + String(i + 1).padStart(2, '0')));
  assert.deepEqual(categoryIds('generic'), Array.from({ length: 6 }, (_, i) => 'X' + String(i + 1).padStart(2, '0')));
  const byId = Object.fromEntries(corpus.queries.map((q) => [q.id, q]));
  for (const id of categoryIds('long_passage')) assert.ok(byId[id].text.length >= 120);
  for (const id of categoryIds('generic')) assert.ok(byId[id].text.length <= 18);
  assert.match(byId.M01.text, /^[\x20-\x7e]+$/); assert.match(byId.M02.text, /[\u3040-\u30ff]/); assert.match(byId.M03.text, /[\uac00-\ud7af]/); assert.match(byId.M04.text, /[¿áéíóúñ]/i);
});

test('R4-SCHEMA-05 labels are separate, exact-keyed and use the intended target map', () => {
  exactKeys(labelsDoc, ['schemaVersion', 'description', 'labels']); assert.equal(labelsDoc.schemaVersion, 1); assert.match(labelsDoc.description, /never enter the searchable store/);
  assert.ok(isRecord(labels)); assert.deepEqual(Object.keys(labels).sort(), corpus.queries.map((q) => q.id).sort());
  const itemIds = new Set(corpus.items.map((x) => x.id)); let pairs = 0; const targets = new Set();
  for (const q of corpus.queries) {
    const label = labels[q.id]; exactKeys(label, ['relevant']); assert.ok(Array.isArray(label.relevant)); assert.equal(new Set(label.relevant).size, label.relevant.length);
    for (const id of label.relevant) assert.ok(itemIds.has(id)); assert.ok(label.relevant.length === 0 || label.relevant.length === 1); pairs += label.relevant.length;
    if (q.category === 'no_relevant' || q.category === 'generic') assert.deepEqual(label.relevant, []); else { assert.equal(label.relevant.length, 1); targets.add(label.relevant[0]); }
  }
  assert.equal(pairs, 30); assert.equal(targets.size, 30); assert.deepEqual([...targets].sort(), corpus.items.slice(0, 30).map((x) => x.id));
  for (const [prefix, start, count] of [['S', 1, 10], ['L', 11, 12], ['M', 23, 4], ['G', 27, 4]]) for (let i = 0; i < count; i += 1) assert.deepEqual(labels[prefix + String(i + 1).padStart(2, '0')], { relevant: ['r4a' + String(start + i).padStart(2, '0')] });
  const decoyIds = corpus.items.slice(30, 42).map((x) => x.id); assert.deepEqual(decoyIds, Array.from({ length: 12 }, (_, i) => 'r4a' + String(31 + i).padStart(2, '0')));
  assert.equal(Object.values(labels).flatMap((x) => x.relevant).some((id) => decoyIds.includes(id)), false);
});

test('R4-SCHEMA-06 label counts and diagnostic negative coverage', () => {
  const counts = {}; for (const [id, v] of Object.entries(labels)) { const c = corpus.queries.find((q) => q.id === id).category; if (v.relevant.length) counts[c] = (counts[c] || 0) + 1; }
  assert.deepEqual(counts, { semantic_rewrite: 10, lexical_trap: 12, multilingual: 4, long_passage: 4 });
  assert.equal(categoryIds('no_relevant').filter((id) => labels[id].relevant.length === 0).length, 10);
  assert.equal(categoryIds('generic').filter((id) => labels[id].relevant.length === 0).length, 6);
  assert.equal(labels.N01.relevant.length + labels.N02.relevant.length, 0);
  assert.deepEqual(freeze.protocol.categoryDefinitions, { ...freeze.protocol.categoryDefinitions, no_relevant: freeze.protocol.categoryDefinitions.no_relevant, generic: freeze.protocol.categoryDefinitions.generic });
  assert.match(freeze.protocol.categoryDefinitions.no_relevant, /absent from every artifact/); assert.match(freeze.protocol.categoryDefinitions.generic, /no substantive information need/);
  assert.match(freeze.protocol.categoryDefinitions.lexical_trap, /tempting wrong neighbor/); assert.match(freeze.protocol.categoryDefinitions.multilingual, /English, Japanese, Korean or Spanish/);
});
