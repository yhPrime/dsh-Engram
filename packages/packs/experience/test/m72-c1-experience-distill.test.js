// M7.2c1 pure experience distill assessor tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessDistillCandidate, EXPERIENCE_DISTILL_POLICY_VERSION, EXPERIENCE_DISTILL_ROUTES,
} from '../src/index.js';

const SOURCE = 'When writing a temp directory test, always close handles before removing it.';
function candidate(overrides = {}, dataOverrides = {}) {
  return {
    kind: 'experience', sourceRef: 'session:s1:event:4', excerpt: 'always close handles before removing it',
    data: { text: 'When writing a temp directory test, always close handles before removing it.', title: 'Temp handles', scope: 'tests', conditions: ['windows'], ...dataOverrides },
    ...overrides,
  };
}
function ctx(extra = {}) { return { sourceText: SOURCE, sessionId: 's1', eventId: 'evt-4', ...extra }; }

test('transferable practice with scope, original sourceRef and true excerpt is accepted', () => {
  const input = candidate();
  const result = assessDistillCandidate(input, ctx());
  assert.equal(result.decision, 'accept');
  assert.equal(result.policyVersion, EXPERIENCE_DISTILL_POLICY_VERSION);
  assert.equal(result.route, null);
  assert.equal(result.sourceRef, 'session:s1:event:4');
  assert.equal(result.excerpt, 'always close handles before removing it');
  assert.match(result.sourceRefHash, /^[0-9a-f]{64}$/);
  assert.match(result.digest, /^[0-9a-f]{64}$/);
  assert.equal(result.data.scope, 'tests');
  assert.equal(result.data.text, input.data.text);
  assert.ok(Object.isFrozen(result)); assert.ok(Object.isFrozen(result.data));
});

test('event logs and transcripts are rejected as not transferable practice', () => {
  for (const text of ['用户：帮我修一下', 'Today I clicked the button and it failed.', 'assistant: done']) {
    const result = assessDistillCandidate(candidate({ excerpt: text }, { text, scope: 'chat' }), ctx({ sourceText: text }));
    assert.equal(result.decision, 'reject', text);
    assert.ok(result.reasons.includes('event-log-not-practice') || result.reasons.includes('not-transferable-practice'));
  }
  assert.equal(assessDistillCandidate(candidate({ eventStream: true }), ctx()).decision, 'reject');
  const noAction = assessDistillCandidate(candidate({ excerpt: 'The sky is blue.' }, { text: 'The sky is blue.', scope: 'general' }), ctx({ sourceText: 'The sky is blue.' }));
  assert.equal(noAction.decision, 'reject');
  assert.ok(noAction.reasons.includes('not-transferable-practice'));
});

test('scope must be explicit and non-empty', () => {
  const missing = assessDistillCandidate(candidate({}, { scope: undefined }), ctx());
  assert.equal(missing.decision, 'needs-evidence');
  assert.ok(missing.reasons.includes('missing-scope'));
  const empty = assessDistillCandidate(candidate({}, { scope: '' }), ctx());
  assert.equal(empty.decision, 'needs-evidence');
  const scoped = assessDistillCandidate(candidate({}, { scope: 'windows-powershell-tests' }), ctx());
  assert.equal(scoped.decision, 'accept');
  assert.equal(scoped.data.scope, 'windows-powershell-tests');
});

test('original sourceRef and a true excerpt are required; paraphrase or missing excerpt needs evidence', () => {
  const noRef = assessDistillCandidate(candidate({ sourceRef: undefined }), ctx());
  assert.equal(noRef.decision, 'needs-evidence'); assert.ok(noRef.reasons.includes('missing-source-ref'));
  const noExcerpt = assessDistillCandidate(candidate({ excerpt: undefined }), ctx());
  assert.equal(noExcerpt.decision, 'needs-evidence'); assert.ok(noExcerpt.reasons.includes('missing-excerpt'));
  const paraphrase = assessDistillCandidate(candidate({ excerpt: 'model paraphrased summary not in source' }), ctx());
  assert.equal(paraphrase.decision, 'needs-evidence'); assert.ok(paraphrase.reasons.includes('excerpt-not-in-source'));
  const unverified = assessDistillCandidate(candidate({ excerptVerified: false }), { sessionId: 's1' });
  assert.equal(unverified.decision, 'needs-evidence'); assert.ok(unverified.reasons.includes('excerpt-unverified'));
  const verified = assessDistillCandidate(candidate({ excerptVerified: true }), { sessionId: 's1' });
  assert.equal(verified.decision, 'accept');
});

test('model self-rating, confidence-as-evidence and claimed outcomes are never evidence', () => {
  const selfRated = assessDistillCandidate(candidate({ selfRated: true }), ctx());
  assert.equal(selfRated.decision, 'reject'); assert.ok(selfRated.reasons.includes('model-self-report-not-evidence'));
  const modelSource = assessDistillCandidate(candidate(), ctx({ sourceKind: 'model' }));
  assert.equal(modelSource.decision, 'reject'); assert.ok(modelSource.reasons.includes('model-self-report-not-evidence'));
  const selfEvaluation = assessDistillCandidate(candidate({ selfEvaluation: true }), ctx());
  assert.equal(selfEvaluation.decision, 'reject');
  const claimed = assessDistillCandidate(candidate({}, { observedOutcome: 'helped' }), ctx());
  assert.equal(claimed.decision, 'reject'); assert.ok(claimed.reasons.includes('claimed-outcome-not-evidence'));
  assert.equal(claimed.claimedOutcomeUsed, false);
  const confidence = assessDistillCandidate(candidate({}, { confidence: 0.99 }), ctx());
  assert.equal(confidence.decision, 'accept');
  assert.notEqual(confidence.decision, 'verified');
  assert.equal(confidence.decision === 'reject' && confidence.reasons.includes('self-rating'), false);
});

test('exact duplicates reject and embedding gray band or near duplicates need evidence', () => {
  const input = candidate();
  const exact = assessDistillCandidate(input, ctx({ existingTexts: ['  ' + SOURCE.toUpperCase() + '  '] }));
  assert.equal(exact.decision, 'reject'); assert.ok(exact.reasons.includes('duplicate-exact'));
  const gray = assessDistillCandidate(input, ctx({ embeddingSimilarity: 0.88 }));
  assert.equal(gray.decision, 'needs-evidence'); assert.ok(gray.reasons.includes('gray-band-embedding'));
  const near = assessDistillCandidate(input, ctx({ embeddingSimilarity: 0.96 }));
  assert.equal(near.decision, 'needs-evidence'); assert.ok(near.reasons.includes('duplicate-embedding-similar'));
  const distinct = assessDistillCandidate(input, ctx({ existingTexts: ['A completely different transferable practice.'], embeddingSimilarity: 0.2 }));
  assert.equal(distinct.decision, 'accept');
});

test('non-experience shapes are routed to rule, memory or skill with zero candidate data', () => {
  assert.deepEqual([...EXPERIENCE_DISTILL_ROUTES], ['rule', 'memory', 'skill']);
  const rule = assessDistillCandidate({ kind: 'rule', data: { text: 'Always verify.' } });
  assert.equal(rule.decision, 'route'); assert.equal(rule.route, 'rule'); assert.equal(rule.data, null);
  const memory = assessDistillCandidate({ kind: 'memory', data: { text: 'User prefers dark mode.' } });
  assert.equal(memory.decision, 'route'); assert.equal(memory.route, 'memory'); assert.equal(memory.data, null);
  const skill = assessDistillCandidate({ kind: 'skill', data: { name: 'pack', steps: ['a', 'b'] } });
  assert.equal(skill.decision, 'route'); assert.equal(skill.route, 'skill'); assert.equal(skill.data, null);
  const shape = assessDistillCandidate({ shape: 'memory', data: { text: 'x' } });
  assert.equal(shape.route, 'memory');
});

test('existing 337 legacy experience candidates are not re-evaluated, mutated or rewritten by distill', () => {
  // Legacy candidates have no original sourceRef/excerpt: distill returns needs-evidence and keeps input untouched.
  const legacy = { kind: 'experience', data: { text: 'Always close handles before removing temp directories.', title: 'legacy', scope: 'tests' } };
  const before = JSON.stringify(legacy);
  const result = assessDistillCandidate(legacy, { sessionId: 'legacy-session' });
  assert.equal(result.decision, 'needs-evidence');
  assert.ok(result.reasons.includes('missing-source-ref'));
  assert.equal(JSON.stringify(legacy), before);
  assert.equal('sourceRef' in legacy, false);
  assert.equal('excerpt' in legacy, false);
  // Pure assessor has no write channel: only accept carries capture-ready data.
  assert.equal(result.data, null);
});
