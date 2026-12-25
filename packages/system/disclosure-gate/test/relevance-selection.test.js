import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEVANCE_MAX_EXCLUDED, RELEVANCE_QUERY_MAX_CHARS, RELEVANCE_THRESHOLDS, SEMANTIC_SELECTION_VERSION,
  buildSelectionQueries, selectSemanticCandidates,
} from '../src/relevance-selection.js';

function meta(nodeId, extra = {}) {
  return {
    nodeId, revision: 1, typeId: 'memory.fact', materialKind: 'memory',
    scope: '', text: 'distinct text ' + nodeId, ...extra,
  };
}

function describeFrom(map) {
  return (nodeId) => map[nodeId] ?? meta(nodeId);
}

function fakeIndex({ lexical, semantic, lexicalError, semanticError } = {}) {
  return {
    searchLexical(query, options) {
      if (lexicalError) throw lexicalError;
      if (typeof lexical === 'function') return lexical(query, options);
      return lexical ?? [];
    },
    searchSemantic(query, options) {
      if (semanticError) throw semanticError;
      const value = typeof semantic === 'function' ? semantic(query, options) : semantic;
      return value ?? { status: 'ok', candidates: [] };
    },
  };
}

const lexicalItem = (nodeId, score = 0.01) => ({ nodeId, score, reason: 'lexical' });
const semanticItem = (nodeId, score) => ({ nodeId, score, reason: 'semantic' });
const semOk = (...candidates) => ({ status: 'ok', candidates });

test('selection queries are bounded to code points, keep the primary source, and derive a deduplicated focus channel', () => {
  const long = 'q'.repeat(1500);
  const snapshot = {
    queryText: long, latestUserIntent: long, latestToolFocus: 'toolterm', visibleAssistantFocus: '',
    currentTaskState: 'stateterm', task: 'taskterm', project: 'projectterm',
    activeFiles: ['a.js', 'b.js'], entities: ['entityterm'],
  };
  const queries = buildSelectionQueries(snapshot);
  assert.equal(queries.primary.source, 'queryText');
  assert.equal([...queries.primary.text].length, RELEVANCE_QUERY_MAX_CHARS);
  assert.ok([...queries.focus.text].length <= RELEVANCE_QUERY_MAX_CHARS);
  assert.equal(queries.focus.sources[0], 'latestToolFocus');
  assert.equal(queries.focus.sources.includes('queryText'), false);
  assert.equal(queries.focus.sources.includes('latestUserIntent'), false);
  assert.ok(queries.focus.text.startsWith('toolterm stateterm taskterm projectterm'));
  assert.equal(queries.focus.text.includes(long), false);
  const longFocus = buildSelectionQueries({ queryText: 'alpha', latestToolFocus: 't'.repeat(1500) });
  assert.equal([...longFocus.focus.text].length, RELEVANCE_QUERY_MAX_CHARS);
  const emoji = buildSelectionQueries({ queryText: '\u{1F600}'.repeat(1100) });
  assert.equal([...emoji.primary.text].length, RELEVANCE_QUERY_MAX_CHARS);
});

test('dual-channel calibration uses semantic score with lexical presence and never adds a bonus; focus only breaks ties', () => {
  const snapshot = { queryText: 'alpha', latestToolFocus: 'focusterm' };
  const index = fakeIndex({
    lexical: (query) => {
      if (query === 'alpha') return [lexicalItem('A', 0.01), lexicalItem('C', 0.02), lexicalItem('D', 0.03)];
      if (query === 'focusterm') return [lexicalItem('D', 0.9), lexicalItem('E', 0.95)];
      return [];
    },
    semantic: semOk(semanticItem('A', 0.8), semanticItem('B', 0.7), semanticItem('D', 0.8)),
  });
  const plain = selectSemanticCandidates({ snapshot, index, describeCandidate: describeFrom({}) });
  assert.equal(plain.status, 'ok');
  assert.equal(plain.selectionVersion, SEMANTIC_SELECTION_VERSION);
  assert.deepEqual(plain.items.map((item) => item.nodeId), ['D', 'A']);
  for (const item of plain.items) assert.equal(item.confidence, 0.8);
  const a = plain.items.find((item) => item.nodeId === 'A');
  assert.deepEqual(a.evidence.map((entry) => [entry.channel, entry.score]), [['lexical.query', 0.01], ['semantic.query', 0.8]]);
  const d = plain.items.find((item) => item.nodeId === 'D');
  const focus = d.evidence.find((entry) => entry.channel === 'focus.lexical');
  assert.equal(focus.score, 0.9);
  assert.deepEqual([...focus.sources], ['latestToolFocus']);
  assert.equal(d.confidence, 0.8, 'focus must not raise confidence');
  const byId = new Map(plain.excluded.map((entry) => [entry.nodeId, entry]));
  assert.equal(byId.get('B').confidence, 0.35, 'semantic-only support is halved when lexical is absent');
  assert.equal(byId.get('B').reason, 'below_threshold');
  assert.equal(byId.get('C').confidence, 0, 'lexical-only support cannot pass when semantic is available');
  assert.equal(byId.get('E').reason, 'below_threshold', 'focus-only candidate must not be admitted');
  assert.equal(byId.get('E').evidence.find((entry) => entry.channel === 'focus.lexical').sources[0], 'latestToolFocus');
  assert.equal(plain.querySource, 'queryText');
  assert.deepEqual(plain.channels.map((channel) => [channel.id, channel.status]), [
    ['lexical.query', 'ok'], ['semantic.query', 'ok'], ['focus.lexical', 'ok'],
  ]);
  assert.deepEqual(selectSemanticCandidates({ snapshot, index, describeCandidate: describeFrom({}) }), plain);
});

test('dual-channel threshold boundaries reject below 0.5, abstain in the 0.5..2/3 band, and accept at 2/3', () => {
  const snapshot = { queryText: 'alpha' };
  const run = (scores) => selectSemanticCandidates({
    snapshot,
    index: fakeIndex({
      lexical: scores.map((entry) => lexicalItem(entry.nodeId, 0.01)),
      semantic: semOk(...scores.map((entry) => semanticItem(entry.nodeId, entry.score))),
    }),
    describeCandidate: describeFrom({}),
  });
  const exact = run([{ nodeId: 'exact', score: RELEVANCE_THRESHOLDS.acceptDual }]);
  assert.equal(exact.status, 'ok');
  assert.equal(exact.items[0].confidence, RELEVANCE_THRESHOLDS.acceptDual);
  const uncertain = run([{ nodeId: 'uncertain', score: RELEVANCE_THRESHOLDS.acceptDual - 0.01 }]);
  assert.equal(uncertain.status, 'abstain');
  assert.equal(uncertain.code, 'RELEVANCE_ABSTAIN');
  assert.equal(uncertain.reason, 'uncertain');
  assert.deepEqual(uncertain.items, []);
  assert.equal(uncertain.excluded[0].reason, 'uncertain');
  const rejected = run([{ nodeId: 'rejected', score: 0.49 }]);
  assert.equal(rejected.status, 'empty');
  assert.equal(rejected.reason, 'below_threshold');
  assert.equal(rejected.excluded[0].reason, 'below_threshold');
  const missingLexical = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({ lexical: [], semantic: semOk(semanticItem('no-lex', 0.9)) }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(missingLexical.status, 'empty');
  assert.equal(missingLexical.excluded[0].confidence, 0.45);
});

test('missing channels degrade conservatively: semantic-only uses 0.8, lexical-only uses reciprocal rank, both missing is explicit', () => {
  const snapshot = { queryText: 'alpha' };
  const semanticOnly = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({ lexicalError: Object.assign(new Error('no lexical'), { code: 'RELEVANCE_CHANNEL_UNAVAILABLE' }), semantic: semOk(semanticItem('S1', 0.8), semanticItem('S2', 0.79)) }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(semanticOnly.status, 'ok');
  assert.deepEqual(semanticOnly.items.map((item) => item.nodeId), ['S1']);
  assert.equal(semanticOnly.items[0].confidence, 0.8);
  assert.equal(semanticOnly.channels.find((channel) => channel.id === 'lexical.query').status, 'unavailable');
  const s2 = semanticOnly.excluded.find((entry) => entry.nodeId === 'S2');
  assert.equal(s2.reason, 'uncertain');

  const lexicalOnly = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({
      lexical: [lexicalItem('L1', 0.000001), lexicalItem('L2', 0.000001), lexicalItem('L3', 0.000001)],
      semantic: { status: 'paused', code: 'EMBEDDING_DISABLED', reason: 'retrieval.embedding is disabled' },
    }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(lexicalOnly.status, 'ok');
  assert.deepEqual(lexicalOnly.items.map((item) => item.nodeId), ['L1']);
  assert.equal(lexicalOnly.items[0].confidence, 1);
  assert.equal(lexicalOnly.items[0].evidence[0].score, 0.000001, 'raw lexical score stays in evidence');
  assert.deepEqual(lexicalOnly.excluded.map((entry) => [entry.nodeId, entry.reason]), [['L2', 'uncertain'], ['L3', 'below_threshold']]);
  const semChannel = lexicalOnly.channels.find((channel) => channel.id === 'semantic.query');
  assert.equal(semChannel.status, 'unavailable');
  assert.equal(semChannel.code, 'EMBEDDING_DISABLED');

  const bothPaused = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({
      lexicalError: Object.assign(new Error('index off'), { code: 'INDEX_FEATURE_DISABLED' }),
      semantic: { status: 'paused', code: 'INDEX_FEATURE_DISABLED', reason: 'index off' },
    }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(bothPaused.status, 'paused');
  assert.equal(bothPaused.code, 'INDEX_FEATURE_DISABLED');
  const bothMissing = selectSemanticCandidates({ snapshot, index: {}, describeCandidate: describeFrom({}) });
  assert.equal(bothMissing.status, 'unavailable');
  assert.equal(bothMissing.code, 'RELEVANCE_CHANNELS_UNAVAILABLE');
});

test('malformed scores and results fail closed per channel; only floating-point epsilon is normalized to one', () => {
  const snapshot = { queryText: 'alpha' };
  const badTop = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({
      lexical: [lexicalItem('L1', 0.000001)],
      semantic: semOk(semanticItem('L1', 1.2)),
    }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(badTop.status, 'ok', 'valid lexical channel degrades to single-channel');
  assert.equal(badTop.items[0].nodeId, 'L1');
  assert.equal(badTop.items[0].confidence, 1);
  assert.equal(badTop.channels.find((channel) => channel.id === 'semantic.query').status, 'invalid');
  assert.equal(badTop.channels.find((channel) => channel.id === 'semantic.query').code, 'RELEVANCE_CHANNEL_INVALID');
  const bothBad = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({ lexical: 'not-an-array', semantic: semOk(semanticItem('L1', Number.NaN)) }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(bothBad.status, 'unavailable');
  assert.equal(bothBad.code, 'RELEVANCE_CHANNELS_UNAVAILABLE');
  assert.deepEqual(bothBad.items, []);
  const epsilon = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({ lexical: [lexicalItem('L1')], semantic: semOk(semanticItem('L1', 1 + Number.EPSILON)) }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(epsilon.status, 'ok');
  assert.equal(epsilon.items[0].confidence, 1);
  const outside = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({ lexical: [lexicalItem('L1')], semantic: semOk(semanticItem('L1', 1.0001)) }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(outside.status, 'ok');
  assert.equal(outside.channels.find((channel) => channel.id === 'semantic.query').status, 'invalid');
});

test('the same node from several channels becomes one candidate with merged evidence in channel order', () => {
  const snapshot = { queryText: 'alpha', latestToolFocus: 'focusterm' };
  const result = selectSemanticCandidates({
    snapshot,
    index: fakeIndex({
      lexical: (query) => (query === 'alpha' ? [lexicalItem('N1', 0.01)] : [lexicalItem('N1', 0.02), lexicalItem('F-only', 0.9)]),
      semantic: semOk(semanticItem('N1', 0.8)),
    }),
    describeCandidate: describeFrom({}),
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.items.map((item) => item.nodeId), ['N1']);
  assert.deepEqual(result.items[0].evidence.map((entry) => entry.channel), ['lexical.query', 'semantic.query', 'focus.lexical']);
  assert.equal(result.items[0].confidence, 0.8);
  assert.ok(result.excluded.some((entry) => entry.nodeId === 'F-only' && entry.reason === 'below_threshold'));
});

test('exact normalized content dedupe keeps the strongest accepted node within the same kind and scope', () => {
  const nodes = {
    A: meta('A', { text: 'Same  text, HERE!', scope: 'ops' }),
    B: meta('B', { text: 'same text here', scope: 'ops' }),
    C: meta('C', { text: 'same text here', scope: 'other' }),
    D: meta('D', { materialKind: 'experience', typeId: 'experience.lesson', text: 'same text here', scope: 'ops' }),
  };
  const result = selectSemanticCandidates({
    snapshot: { queryText: 'alpha' },
    index: fakeIndex({
      lexical: ['A', 'B', 'C', 'D'].map((id) => lexicalItem(id, 0.01)),
      semantic: semOk(semanticItem('A', 0.95), semanticItem('B', 0.9), semanticItem('C', 0.85), semanticItem('D', 0.8)),
    }),
    describeCandidate: describeFrom(nodes),
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.items.map((item) => item.nodeId), ['A', 'C', 'D']);
  const duplicate = result.excluded.find((entry) => entry.nodeId === 'B');
  assert.equal(duplicate.reason, 'duplicate_cluster');
  assert.equal(duplicate.duplicateOf, 'A');
  assert.equal(duplicate.evidence.length, 2);
});

test('dedupe preserves technical symbols: C++, C# and C stay distinct while punctuation still normalizes', () => {
  const nodes = {
    plus: meta('plus', { text: 'Use C++ compiler' }),
    plain: meta('plain', { text: 'Use C compiler' }),
    hash: meta('hash', { text: 'Use C# compiler' }),
    hashPunct: meta('hashPunct', { text: 'Use C# compiler!' }),
  };
  const result = selectSemanticCandidates({
    snapshot: { queryText: 'alpha' },
    index: fakeIndex({
      lexical: ['plus', 'plain', 'hash', 'hashPunct'].map((id) => lexicalItem(id, 0.01)),
      semantic: semOk(semanticItem('plus', 0.95), semanticItem('plain', 0.9), semanticItem('hash', 0.88), semanticItem('hashPunct', 0.86)),
    }),
    describeCandidate: describeFrom(nodes),
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.items.map((item) => item.nodeId), ['plus', 'plain', 'hash']);
  const duplicate = result.excluded.find((entry) => entry.nodeId === 'hashPunct');
  assert.equal(duplicate.reason, 'duplicate_cluster');
  assert.equal(duplicate.duplicateOf, 'hash');
});

test('skill dedupe compares normalized name/description/whenToUse tuples so field boundaries are preserved', () => {
  const nodes = {
    split: meta('split', {
      materialKind: 'skill', typeId: 'skill.entry', text: '', dedupeFields: ['Data', 'Base', ''],
    }),
    joined: meta('joined', {
      materialKind: 'skill', typeId: 'skill.entry', text: '', dedupeFields: ['Database', '', ''],
    }),
    splitPunctuation: meta('splitPunctuation', {
      materialKind: 'skill', typeId: 'skill.entry', text: '', dedupeFields: ['data!', 'BASE', ''],
    }),
  };
  const result = selectSemanticCandidates({
    snapshot: { queryText: 'alpha' },
    index: fakeIndex({
      lexical: ['split', 'joined', 'splitPunctuation'].map((id) => lexicalItem(id, 0.01)),
      semantic: semOk(semanticItem('split', 0.95), semanticItem('joined', 0.9), semanticItem('splitPunctuation', 0.85)),
    }),
    describeCandidate: describeFrom(nodes),
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.items.map((item) => item.nodeId), ['split', 'joined']);
  const duplicate = result.excluded.find((entry) => entry.nodeId === 'splitPunctuation');
  assert.equal(duplicate.reason, 'duplicate_cluster');
  assert.equal(duplicate.duplicateOf, 'split');
});

test('candidate pool and excluded diagnostics stay bounded and deterministic', () => {
  const ids = Array.from({ length: 40 }, (_, index) => 'n' + String(index).padStart(2, '0'));
  const nodes = Object.fromEntries(ids.map((id) => [id, meta(id)]));
  const result = selectSemanticCandidates({
    snapshot: { queryText: 'alpha' },
    index: fakeIndex({
      lexical: ids.map((id) => lexicalItem(id, 0.01)),
      semantic: semOk(...ids.map((id, index) => semanticItem(id, 0.9 - index * 0.001))),
    }),
    describeCandidate: describeFrom(nodes),
    maxItems: 3,
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.items.map((item) => item.nodeId), ['n00', 'n01', 'n02']);
  assert.equal(result.excluded.length, 27, '30 pooled candidates minus 3 selected');
  assert.ok(result.excluded.length <= 30);
  assert.ok(RELEVANCE_MAX_EXCLUDED >= 30);
  assert.equal(result.excluded.every((entry) => entry.reason === 'limit_exceeded'), true);
  assert.equal(result.excluded.some((entry) => entry.nodeId === 'n03'), true);
  assert.equal(result.excluded.some((entry) => entry.nodeId === 'n39'), false, 'candidate pool is capped at 30');
  assert.equal(result.channels.find((channel) => channel.id === 'lexical.query').count, 30);
});
