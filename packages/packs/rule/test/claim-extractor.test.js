// Pure claim extraction: committed memory.fact nodes and pre-gate memory candidates produce
// deterministic rule candidates with provenance; weak/ambiguous/malformed inputs produce nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  RuleClaimExtractor, claimRuleCandidates, classifyRuleClaim, RULE_CLAIM_EVIDENCE,
  RULE_CLAIM_EXTRACTOR_ID, RULE_CLAIM_POLICY_VERSION,
} from '../src/index.js';
import { bootRule } from './helpers.js';
import { S1_REVIEW_ORACLE_FIXTURES, S1_REVIEW_ORACLE_COUNTS } from './s1-review-oracle-fixtures.js';
import { S1_REVIEW_FIX3_FIXTURES, S1_REVIEW_FIX3_COUNTS } from './s1-review-fix3-fixtures.js';

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const prose = { title: '回答格式', text: '用户明确要求：所有回答先给结论。' };
const node = (id, data = prose, extra = {}) => ({
  id, typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', revision: 1, data, ...extra,
});
const deepFrozen = (value, seen = new Set()) => {
  if (!value || typeof value !== 'object' || seen.has(value)) return true;
  seen.add(value);
  if (!Object.isFrozen(value)) return false;
  return Reflect.ownKeys(value).every((key) => deepFrozen(value[key], seen));
};

test('committed strong Chinese memory.fact claim yields one frozen rule candidate with exact provenance and deterministic keys', () => {
  const raw = {
    title: '  回答格式  ', text: '  用户明确要求：所有回答先给结论。  ', theme: 'communication', tags: ['format'], kind: 'fact',
    confidence: 0.9, scope: ' project ', environment: 'production',
    validFrom: '2026-12-24T12:00:00.123456789+08:00', validUntil: '2027-12-24T12:00:00Z',
  };
  const source = node('memory:committed/一', raw);
  const copy = JSON.stringify(source);
  const out = claimRuleCandidates(source);
  assert.equal(Array.isArray(out), true);
  assert.equal(out.length, 1);
  assert.ok(Object.isFrozen(out) && deepFrozen(out));
  const c = out[0];
  const expectedData = {
    text: '用户明确要求：所有回答先给结论。', title: '回答格式', scope: 'project', environment: 'production',
    validFrom: raw.validFrom, validUntil: raw.validUntil,
  };
  const canonicalKey = 'rule:' + sha256('回答格式\n用户明确要求：所有回答先给结论。');
  const candidateId = 'rule-claim:' + sha256('memory-node\0memory:committed/一\0' + canonicalKey);
  assert.deepEqual(c.data, expectedData);
  assert.equal(c.canonicalKey, canonicalKey);
  assert.match(c.canonicalKey, /^rule:[0-9a-f]{64}$/u);
  assert.equal(c.candidateId, candidateId);
  assert.equal(c.kind, 'rule');
  assert.equal(c.operation, 'remember');
  assert.equal(c.evidence, 'explicit-user-rule');
  assert.equal(c.evidence, RULE_CLAIM_EVIDENCE);
  assert.deepEqual(c.sourceNodeIds, ['memory:committed/一']);
  assert.equal(c.sourceCandidateId, null);
  assert.deepEqual(c.sourceRefs, []);
  assert.equal(c.independenceKey, 'rule-source:memory-node:' + sha256('memory:committed/一'));
  assert.equal(c.observedOutcome, null);
  assert.equal(c.extractor, RULE_CLAIM_EXTRACTOR_ID);
  assert.equal(c.extractor, 'rule-claim-extractor');
  assert.equal(c.policyVersion, RULE_CLAIM_POLICY_VERSION);
  assert.equal(c.policyVersion, 'rule-claim-v1');
  assert.deepEqual(Object.keys(c).sort(), [
    'candidateId', 'kind', 'operation', 'data', 'canonicalKey', 'sourceRefs', 'independenceKey', 'observedOutcome',
    'extractor', 'policyVersion', 'evidence', 'sourceNodeIds', 'sourceCandidateId',
  ].sort());
  assert.equal(JSON.stringify(source), copy, 'extraction must not mutate the committed node');
  assert.equal(source.data.theme, 'communication');
});

test('an untitled English committed claim derives a valid title from its text and classifies on normalized fields', () => {
  const text = '  The user explicitly requires that every answer begin with a concise summary and that every path use forward slashes.  ';
  const out = claimRuleCandidates(node('mem-en', { text, kind: 'preference', theme: 'format' }));
  assert.equal(out.length, 1);
  const c = out[0];
  assert.equal(c.data.text, text.trim());
  assert.equal(c.data.title, [...text.trim()].slice(0, 120).join('').trim());
  assert.ok([...c.data.title].length <= 120 && c.data.title.trim().length > 0);
  assert.equal(Object.hasOwn(c.data, 'theme'), false);
  assert.equal(Object.hasOwn(c.data, 'kind'), false);
  const normalizedTitle = c.data.title.trim().replace(/\s+/gu, ' ');
  const normalizedText = c.data.text.trim().replace(/\s+/gu, ' ');
  assert.equal(c.canonicalKey, 'rule:' + sha256(normalizedTitle + '\n' + normalizedText));
});

test('pre-gate remember candidates from memory kinds yield rule candidates that carry event refs and candidate provenance, not a source node id', () => {
  const source = {
    candidateId: 'cand:memory:17', kind: 'memory', operation: 'remember', canonicalKey: 'pref:answer-style',
    independenceKey: 'user:format', sourceRefs: ['s1:17', 'raw/events/17.jsonl'], observedOutcome: 'neutral', extractor: 'hot', policyVersion: 'v0',
    data: { text: '用户明确要求：所有回答先给结论。', title: '回答格式', kind: 'preference', scope: 'project' },
  };
  const before = JSON.stringify(source);
  const out = new RuleClaimExtractor().extract(source);
  assert.equal(out.length, 1);
  const c = out[0];
  const canonicalKey = 'rule:' + sha256('回答格式\n用户明确要求：所有回答先给结论。');
  assert.equal(c.canonicalKey, canonicalKey);
  assert.equal(c.candidateId, 'rule-claim:' + sha256('memory-candidate\0cand:memory:17\0' + canonicalKey));
  assert.equal(c.kind, 'rule');
  assert.equal(c.operation, 'remember');
  assert.deepEqual(c.data, { text: '用户明确要求：所有回答先给结论。', title: '回答格式', scope: 'project' });
  assert.deepEqual(c.sourceRefs, ['s1:17', 'raw/events/17.jsonl']);
  assert.notEqual(c.canonicalKey, source.canonicalKey, 'rule identity is not inherited from the memory candidate key');
  assert.equal(c.independenceKey, 'user:format');
  assert.equal(c.observedOutcome, null);
  assert.equal(c.extractor, 'rule-claim-extractor');
  assert.equal(c.policyVersion, 'rule-claim-v1');
  assert.equal(c.evidence, 'explicit-user-rule');
  assert.deepEqual(c.sourceNodeIds, []);
  assert.equal(c.sourceCandidateId, 'cand:memory:17');
  assert.equal(JSON.stringify(source), before, 'source candidate is never modified');
  for (const kind of ['memory.fact', 'memory.fact@1']) {
    const alias = new RuleClaimExtractor().extract({ ...source, kind });
    assert.deepEqual(alias, out, 'memory kind aliases keep the same identity');
  }
});

test('only remember memory inputs can be claimed: non-remember, non-memory, wrong node type/version and malformed identities return no candidates', () => {
  const base = { candidateId: 'c', kind: 'memory', operation: 'remember', data: prose };
  for (const operation of ['correct', 'forget', 'remembered', '', ' ']) {
    assert.deepEqual(claimRuleCandidates({ ...base, operation }), [], operation);
  }
  for (const kind of ['rule', 'rule.directive', 'experience', 'skill', 'memory.note', '']) {
    assert.deepEqual(claimRuleCandidates({ ...base, kind }), [], kind);
  }
  for (const bad of [
    null, undefined, 'string', 42, [], {}, { ...base, candidateId: '' }, { ...base, candidateId: 42 },
    { ...base, candidateId: 'x'.repeat(513) }, { ...base, data: [] }, { ...base, data: null },
    node(''), node('x'.repeat(513)), node('m', prose, { typeId: 'experience.lesson' }), node('m', prose, { schemaVersion: 2 }),
    node('m', prose, { schemaVersion: undefined }), { id: 'm', typeId: 'memory.fact', schemaVersion: 1, data: null },
  ]) assert.deepEqual(claimRuleCandidates(bad), [], JSON.stringify(bad));
});

test('weak attribution never produces a claim, but explicit preference wording inside a clearly attributed requirement does', () => {
  const weakTexts = [
    '所有回答先给结论。', '用户喜欢简洁的回答。', '用户可能要求先给结论。', '用户好像要求使用表格。',
    '用户没有要求固定格式。', '用户不要求给出引用。', 'The user might require concise answers.',
    'The user likes short answers.', 'The user did not require a fixed format.', 'It is required to use tables.',
    // M7 S1 review P1-2 reproductions (plus marked-question/factive variants): no rule candidate.
    '用户不太要求每次先给结论。', '用户不是很要求每次先给结论。', '用户尽量不要求每次先给结论。',
    '用户或许要求先给结论。', 'The user asked if the weather was nice.', 'The user stated that the sky is blue.',
    'The user asked whether every answer must be short.', 'The user stated that every answer must be blue.',
  ];
  for (const text of weakTexts) {
    assert.deepEqual(claimRuleCandidates(node('weak', { title: '猜测', text })), [], text);
    assert.equal(classifyRuleClaim({ title: '猜测', text }).claimed, false, text);
  }
  const strong = claimRuleCandidates(node('strong', { title: '格式', text: '用户明确要求：偏好不变时仍先给结论。' }));
  assert.equal(strong.length, 1);
  assert.equal(strong[0].evidence, 'explicit-user-rule');
  const directiveContent = claimRuleCandidates(node('strong-directive-content', { title: '格式', text: '用户明确要求：不要太长。' }));
  assert.equal(directiveContent.length, 1, 'hedge words inside the directive content do not weaken explicit attribution');
  assert.deepEqual(classifyRuleClaim(prose), { claimed: true, evidence: 'explicit-user-rule', marker: '用户明确要求' });
  assert.ok(Object.isFrozen(classifyRuleClaim(prose)));
  assert.deepEqual(classifyRuleClaim(null), { claimed: false, evidence: null, marker: null });
});

test('claim data validation is fail-closed and strips unknown memory fields; blank titles alone fall back to derived titles', () => {
  const good = { title: '格式', text: '用户明确要求：先给结论。', scope: 'p', environment: 'e', validFrom: '2026-12-24T12:00:00Z', validUntil: '2027-12-24T12:00:00Z' };
  assert.equal(claimRuleCandidates(node('good', good)).length, 1);
  const invalid = [
    {}, { ...good, text: '' }, { ...good, text: '  \n\t ' }, { ...good, text: 7 },
    { ...good, text: '用户明确要求：' + 'x'.repeat(4000) }, { ...good, title: 42 }, { ...good, title: 'x'.repeat(121) },
    { ...good, scope: '' }, { ...good, scope: '   ' }, { ...good, scope: 7 }, { ...good, scope: 'x'.repeat(161) },
    { ...good, environment: '' }, { ...good, environment: '   ' }, { ...good, environment: 8 }, { ...good, environment: 'x'.repeat(161) },
    { ...good, validFrom: 42 }, { ...good, validUntil: null },
  ];
  for (const data of invalid) assert.deepEqual(claimRuleCandidates(node('bad', data)), [], JSON.stringify(data));
  const blankTitle = claimRuleCandidates(node('m', { title: '   ', text: good.text }));
  assert.equal(blankTitle.length, 1);
  assert.equal(blankTitle[0].data.title, good.text);
  const undef = claimRuleCandidates(node('m', { title: undefined, text: good.text, scope: undefined, validFrom: undefined }));
  assert.equal(undef.length, 1);
  assert.deepEqual(Object.keys(undef[0].data), ['text', 'title']);
  const max = claimRuleCandidates(node('max', { title: '题'.repeat(120), text: '用户明确要求：' + '😀'.repeat(3993), scope: '范'.repeat(160), environment: '境'.repeat(160) }));
  assert.equal(max.length, 1);
  assert.equal([...max[0].data.text].length, 4000);
  assert.equal([...max[0].data.title].length, 120);
});

test('canonicalKey deduplicates normalized rule identity across sources while candidateId stays source-specific; repeated same-source claims are identical', () => {
  const a = node('n:a', { title: '格式', text: '用户明确要求：所有回答\n先给结论。' });
  const b = node('n:b', { title: '  格式  ', text: '  用户明确要求：所有回答    先给结论。  ' });
  const one = claimRuleCandidates(a);
  const again = new RuleClaimExtractor().extract(JSON.parse(JSON.stringify(a)));
  assert.deepEqual(one, again);
  assert.throws(() => { one.push('x'); }, TypeError);
  assert.throws(() => { one[0].data.text = 'changed'; }, TypeError);
  const two = claimRuleCandidates(b);
  assert.equal(one.length, 1);
  assert.equal(two.length, 1);
  assert.equal(one[0].canonicalKey, 'rule:' + sha256('格式\n用户明确要求：所有回答 先给结论。'));
  assert.equal(two[0].canonicalKey, one[0].canonicalKey, 'outer and repeated whitespace normalize to one canonical key');
  assert.notEqual(two[0].candidateId, one[0].candidateId, 'different committed source nodes produce distinct candidate ids');
  assert.deepEqual(one[0].sourceNodeIds, ['n:a']);
  assert.deepEqual(two[0].sourceNodeIds, ['n:b']);
  const batch = claimRuleCandidates([a, a, b, node('weak', { title: '偏好', text: '用户喜欢简洁。' }), a]);
  assert.equal(batch.length, 2, 'same-source duplicates collapse; different sources with one canonicalKey stay available for generic dedupe');
  assert.deepEqual(batch.map((c) => c.candidateId), [one[0].candidateId, two[0].candidateId]);
  const otherTitle = claimRuleCandidates(node('n:c', { title: '另一标题', text: '用户明确要求：所有回答先给结论。' }));
  assert.notEqual(otherTitle[0].canonicalKey, claimRuleCandidates(node('n:d', prose))[0].canonicalKey, 'title participates in canonical identity');
});

test('RulePack.claim delegates to the pure extractor without writing nodes, commands or governance records', async (t) => {
  const b = await bootRule(t);
  const source = node('memory:from-runtime', prose);
  const before = ['gam_nodes', 'gam_outbox', 'write_commands', 'governance_reviews', 'governance_sources']
    .map((table) => b.store.get(`SELECT COUNT(*) AS n FROM ${table}`).n);
  const claimed = b.pack.claim(source);
  assert.deepEqual(claimed, claimRuleCandidates(source));
  assert.equal(claimed.length, 1);
  const after = ['gam_nodes', 'gam_outbox', 'write_commands', 'governance_reviews', 'governance_sources']
    .map((table) => b.store.get(`SELECT COUNT(*) AS n FROM ${table}`).n);
  assert.deepEqual(after, before);
  assert.equal(b.pack.list().length, 0);
});

// M7 S1 review fix-2: the reviewer's persisted oracle matrix is now a permanent package
// regression corpus. Do not weaken or delete entries when changing the classifier.
test('S1 reviewer oracle fix-2: all 43 persisted semantic texts classify and extract exactly as reviewed (14 extended variants at both pure layers)', () => {
  assert.deepEqual(S1_REVIEW_ORACLE_COUNTS, { total: 43, coreNeg: 15, corePos: 14, extendedDormant: 14 });
  for (const fixture of S1_REVIEW_ORACLE_FIXTURES) {
    const data = { title: 'S1 oracle ' + fixture.id, text: fixture.text };
    const classification = classifyRuleClaim(data);
    const source = node('s1-oracle/' + fixture.id, { ...data, kind: 'fact', theme: 'review' });
    const candidates = claimRuleCandidates(source);
    if (fixture.expected === 'dormant') {
      assert.deepEqual(classification, { claimed: false, evidence: null, marker: null }, fixture.id + ' classifier must deny');
      assert.ok(Object.isFrozen(classification));
      assert.deepEqual(candidates, [], fixture.id + ' must emit no candidate');
    } else {
      assert.equal(classification.claimed, true, fixture.id + ' must be claimed');
      assert.equal(classification.evidence, RULE_CLAIM_EVIDENCE, fixture.id);
      assert.equal(typeof classification.marker, 'string', fixture.id);
      assert.ok(classification.marker.length > 0 && classification.marker.length <= 80, fixture.id);
      assert.ok(Object.isFrozen(classification));
      assert.equal(candidates.length, 1, fixture.id + ' must emit exactly one candidate');
      assert.equal(candidates[0].evidence, 'explicit-user-rule', fixture.id);
      assert.equal(candidates[0].extractor, 'rule-claim-extractor', fixture.id);
      assert.deepEqual(candidates[0].sourceNodeIds, [source.id], fixture.id);
      assert.deepEqual(candidates[0].data, data, fixture.id);
      assert.ok(Object.isFrozen(candidates) && Object.isFrozen(candidates[0]), fixture.id);
    }
  }
});

// The following controls pin the fix-2 adjudication itself rather than only the reviewer's
// 43 examples: denial first, then a user subject and deontic predicate in the same sentence.
test('fix-2 semantics: denial wins, bare 要 and non-user requires do not claim, and user-subject requires/commands still do', () => {
  const denied = [
    '用户要每次先给结论。', // bare 要 is not an obligation marker
    'It requires delegatable work to be split into small tasks.',
    'Requires delegatable work to be split into small tasks.',
    '用户喜欢简洁。回答必须先给结论。', // attribution in another sentence does not carry over
    'The user likes concise answers. Every answer must be short.',
    '用户不喜欢冗长回答，必须给出引用。',
    'The user likes short answers, every response must cite sources.',
    '我的回答从不要求固定格式。',
    '我的回答没有要求固定格式。',
    'The user might require concise answers.',
    'The user did not require a fixed format.',
    'I do not require a summary.',
    'The user never requires a summary.',
    '用户不可以要求固定格式。',
    'The user should be concise.',
    '用户明确表示必须展示来源。',
    '若用户要求每次先给结论，就照做。',
    '当用户要求简洁回答时，使用要点。',
    'I really think the user requires concise answers.',
    'It seems the user requires concise answers.',
    'Does the user require concise answers',
    'Provided the user requires a summary, give one.',
  ];
  for (const text of denied) {
    const verdict = classifyRuleClaim({ title: '正面的强标题必须使用', text });
    assert.deepEqual(verdict, { claimed: false, evidence: null, marker: null }, text);
    assert.deepEqual(claimRuleCandidates(node('denied', { title: '格式', text })), [], text);
  }
  const accepted = [
    'The user requires delegatable work…', // lead positive control (also with trailing ellipsis)
    'The user requires delegatable work to be split into small tasks.',
    '用户要求：所有回答先给结论。',
    '用户多次强调，输出不得包含寒暄。',
    '用户不断强调：不得省略风险说明。',
    '用户明确要求：尽可能简洁，但不要省略风险。',
    '我的回答必须每次都先给结论。',
    'I require concise answers.',
    'We must always cite sources.',
    'My answers must always start with a summary.',
    'My answers should always start with a summary.',
    'The user should always start with a summary.',
    'The user never omits sources.',
    'I do not use emoji in replies.',
    'The user does not allow emoji-only answers.',
  ];
  for (const text of accepted) {
    const verdict = classifyRuleClaim({ title: '弱标题', text });
    assert.equal(verdict.claimed, true, text);
    assert.equal(verdict.evidence, 'explicit-user-rule', text);
    assert.equal(typeof verdict.marker, 'string', text);
    assert.equal(claimRuleCandidates(node('accepted', { title: '格式', text })).length, 1, text);
  }
});

// M7 S1 fix-3: two-level claim policy over the reviewer's 49-row ordinary-language matrix.
// L1 assigned positives are active candidates; L2 explicit conditional rules are candidates
// with conditional:true; residual negatives emit neither a claim nor a candidate.
test('S1 reviewer fix-3: all 49 rows classify and extract under the two-level policy; only L1 positives lack conditional:true', () => {
  assert.deepEqual(S1_REVIEW_FIX3_COUNTS, { total: 49, residualNeg: 29, conditionalPos: 11, assignedPos: 9 });
  const seen = { active: 0, conditional: 0, denied: 0 };
  for (const fixture of S1_REVIEW_FIX3_FIXTURES) {
    const base = { title: 'S1 fix3 ' + fixture.id, text: fixture.text };
    const source = node('s1-fix3/' + fixture.id, { ...base, kind: 'fact', theme: 'review' });
    const copy = JSON.stringify(source);
    const classification = classifyRuleClaim(base);
    const candidates = claimRuleCandidates(source);
    assert.ok(Object.isFrozen(classification), fixture.id);
    assert.equal(JSON.stringify(source), copy, fixture.id + ' extraction must not mutate its source');
    if (fixture.expected === 'dormant') {
      assert.deepEqual(classification, { claimed: false, evidence: null, marker: null }, fixture.id + ' denial/question/report emits no claim');
      assert.deepEqual(candidates, [], fixture.id + ' residual negatives emit no candidate');
      seen.denied += 1;
    } else {
      const isConditional = fixture.expected === 'conditional-dormant';
      assert.equal(classification.claimed, true, fixture.id + ' is a rule claim');
      assert.equal(classification.evidence, RULE_CLAIM_EVIDENCE, fixture.id);
      assert.equal(typeof classification.marker, 'string', fixture.id);
      assert.ok(classification.marker.length > 0 && classification.marker.length <= 80, fixture.id);
      assert.equal(classification.conditional, isConditional ? true : undefined, fixture.id + ' L1/L2 classification');
      assert.equal(Object.hasOwn(classification, 'conditional'), isConditional, fixture.id + ' only L2 exposes conditional:true');
      assert.equal(candidates.length, 1, fixture.id + ' emits exactly one candidate');
      const c = candidates[0];
      assert.equal(c.kind, 'rule', fixture.id);
      assert.equal(c.operation, 'remember', fixture.id);
      assert.equal(c.evidence, 'explicit-user-rule', fixture.id);
      assert.equal(c.extractor, 'rule-claim-extractor', fixture.id);
      assert.deepEqual(c.sourceNodeIds, [source.id], fixture.id);
      assert.deepEqual(c.data, isConditional ? { ...base, conditional: true } : base, fixture.id + ' candidate data');
      assert.equal(Object.hasOwn(c.data, 'conditional'), isConditional, fixture.id + ' data.conditional is derived for L2 only');
      assert.ok(Object.isFrozen(candidates) && Object.isFrozen(candidates[0]) && deepFrozen(c), fixture.id + ' candidates are deeply frozen');
      if (isConditional) seen.conditional += 1; else seen.active += 1;
    }
  }
  assert.deepEqual(seen, { active: 9, conditional: 11, denied: 29 });
  const ellipsis = 'The user requires delegatable work…';
  const verdict = classifyRuleClaim({ title: 'weak title', text: ellipsis });
  assert.equal(verdict.claimed, true);
  assert.equal(verdict.evidence, 'explicit-user-rule');
  assert.equal(Object.hasOwn(verdict, 'conditional'), false, 'explicit lead positive control remains L1');
  assert.equal(claimRuleCandidates(node('ellipsis-positive', { title: 'x', text: ellipsis })).length, 1);
});
