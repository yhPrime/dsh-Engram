// Local fake-transport selftest for the bounded unseen-v3 runner. No network, no key.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runUnseenV3Suite, UNSEEN_V3_PREREG_REL } from './run-unseen-v3.mjs';
import { createDirectOfficialHostChat, getOfficialTransportCertificate, DIRECT_OFFICIAL_CERTIFICATE_SCHEMA } from './direct-official-adapter.mjs';
import { RULE_REVIEW_V3_PROMPTS } from '../../kernel/rules/rule-review-v3-contract.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const preregRaw = fs.readFileSync(path.join(root, UNSEEN_V3_PREREG_REL)); const prereg = JSON.parse(preregRaw.toString('utf8'));
const out = fs.mkdtempSync('D:/DSH-data/tmp/engram-unseen-v3-runner-selftest-');
const seenPrompts = []; let calls = 0;
const ok = (stage) => {
  let payload;
  if (stage === 'triage') payload = { version: 3, verdict: 'clarify' }; else if (stage === 'challenge') payload = { version: 3, verdict: 'pass' };
  else if (stage === 'details') { const m = /^([\s\S]{4})/.exec(currentSeedText); const snippet = m ? m[1] : currentSeedText; payload = { version: 1, verdict: 'clarify', summary: '模拟歧义：需要确认适用范围。', ambiguities: [{ snippet, start: 0, end: snippet.length, issue: 'scope', interpretations: [{ understanding: '适用于当前任务', consequence: '仅本轮' }, { understanding: '适用于今后所有任务', consequence: '长期约束' }], question: '这条规则只用于本轮还是长期适用？', options: [] }], conflicts: [], notes: null }; }
  else throw new Error('unexpected stage');
  return { ok: true, channel: 'mock-local', provider: 'mock-local', model: 'deepseek-flash', requestedModel: 'deepseek-chat', directedOfficialTransport: true, nativeHostLlmStream: false, text: JSON.stringify(payload), usage: { inputTokens: 20, outputTokens: 5, reasoningTokens: 0, totalTokens: 25 }, finish: { kind: 'stop', reason: 'stop' }, latencyMs: 1 };
};
let currentSeedText = '';
async function baseHostChat(ctx, options) {
  calls += 1; const stage = Object.keys(RULE_REVIEW_V3_PROMPTS).find((k) => RULE_REVIEW_V3_PROMPTS[k] === options.system); if (!stage) throw new Error('unknown system prompt stage'); seenPrompts.push({ stage, user: options.user, system: options.system, maxTokens: options.maxTokens });
  // Seeds are identified by the explicit seed ruleId in the per-call user prompt; use triage clarify for them.
  if (stage === 'triage') {
    // Mock transport script: calls are deterministic. U01..U18 use 2 calls each; each seed/conflict candidate uses 2 calls (seed triage+details, then candidate triage+challenge). A projected seed id in candidate context must NOT make the candidate look like the seed call.
    const hasSeed = calls >= 37 && calls <= 68 && ((calls - 37) % 4 === 0);
    if (hasSeed) { const candidate = prereg.cases.find((c) => c.seedBaselineText && options.user.includes(c.seedBaselineText.slice(0, 8))); currentSeedText = candidate ? candidate.seedBaselineText : ''; return { ...ok('triage'), text: JSON.stringify({ version: 3, verdict: 'clarify' }) }; }
    return { ...ok('triage'), text: JSON.stringify({ version: 3, verdict: 'pass' }) };
  }
  if (stage === 'challenge') return { ...ok('challenge'), text: JSON.stringify({ version: 3, verdict: 'pass' }) };
  if (stage === 'details') return ok('details');
  throw new Error('bad stage');
}
// Deliberately try to spoof every public field a naive runner might trust. None of these can create the adapter module's private WeakMap certificate.
const forgedCertificate = { schema: DIRECT_OFFICIAL_CERTIFICATE_SCHEMA, issuer: 'spoof', transport: 'direct-official-chat-completions', injectedFetch: false };
const adapter = { version: 'mock-local-selftest', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com', transport: 'direct-official-chat-completions', nativeHostLlmStream: false, certified: true, isRealModelEvidence: true, certificate: forgedCertificate, officialTransportCertificate: forgedCertificate, getBudget: () => ({ httpAttempts: calls, totalAttemptBudget: 320, remaining: 320 - calls, logicalCalls: calls, maxAttempts: 3, attemptTimeoutMs: 30000, fatalBlocked: null }), getAudit: () => [], getHttpAttempts: () => calls, getLogicalCalls: () => calls };
try {
  const result = await runUnseenV3Suite({ prereg, preregSha256: '8f93d8543c24e10ad656d7985c02120f7a137bc9bacfaeec0c16b5599cf3843d', baseHostChat, outputRoot: out, label: 'LOCAL_FAKE_RUNNER_SELFTEST_NOT_REAL_EVIDENCE', mode: 'real', health: { ok: true, mock: true, networkUsed: false }, implementation: null, secrets: ['not-a-real-secret-selftest-marker'], adapter });
  assert.equal(result.report.status, 'completed'); assert.equal(result.report.cases.length, 36); assert.ok(result.report.score);
  // F5 regression: this field must exist and survive JSON serialization under its correct name/value.
  const persistedReport = JSON.parse(fs.readFileSync(result.reportPath, 'utf8')); const persistedSummary = JSON.parse(fs.readFileSync(result.summaryPath, 'utf8'));
  for (const research of [result.report.researchSummary, result.summary.researchSummary, persistedReport.researchSummary, persistedSummary.researchSummary]) { assert.equal(Object.hasOwn(research, 'fullyGoldSatisfiedCount'), true); assert.equal(typeof research.fullyGoldSatisfiedCount, 'number'); assert.equal(research.fullyGoldSatisfiedCount, result.report.score.metrics.overall.fullyGoldSatisfiedCases); assert.equal(Object.hasOwn(result.report.score.metrics.overall, 'fullyGoldSatisfiedCount'), false); }
  // F6 regression: an injected/fake hostChat and spoofed certificate fields never qualify as real evidence.
  assert.equal(result.report.isRealModelEvidence, false); assert.equal(result.summary.isRealModelEvidence, false); assert.equal(persistedReport.isRealModelEvidence, false); assert.equal(persistedSummary.isRealModelEvidence, false);
  assert.equal(result.report.syntheticOrInjectedTransport, true); assert.equal(result.summary.syntheticOrInjectedTransport, true); assert.equal(result.report.mode, 'synthetic-or-injected'); assert.equal(result.summary.mode, 'synthetic-or-injected');
  assert.equal(result.report.transportEvidenceClass, 'synthetic-or-injected-uncertified'); assert.equal(result.report.transport.kind, 'synthetic-or-injected-uncertified'); assert.equal(result.report.transport.networkUsed, false); assert.equal(result.report.transport.certificate, null); assert.equal(result.report.transport.syntheticOrInjectedTransport, true);
  assert.equal(result.report.adapter.certified, false); assert.equal(result.report.adapter.transport, 'synthetic-or-injected-uncertified'); assert.equal(result.summary.transport.syntheticOrInjectedTransport, true); assert.equal(result.summary.transport.networkUsed, false);
  const conflicts = result.report.cases.filter((c) => c.category === 'conflict_with_active_seed'); assert.equal(conflicts.length, 8);
  for (const c of conflicts) { assert.equal(c.trustedRiskContextForCandidate.inactiveUserRules.length, 1, c.id + ' projected inactive'); assert.equal(c.trustedRiskContextForCandidate.inactiveUserRules[0].ruleId, 'unseen_v3_' + c.id + '_seed'); assert.equal(c.trustedRiskContextForCandidate.inactiveUserRules[0].activationState, 'clarify'); assert.equal(c.trustedRiskContextForCandidate.inactiveUserRules[0].confirmedText, c.seedInput); assert.equal(c.seedBaseline.trustedProjection.projectionTarget, 'inactiveUserRules'); assert.equal(c.seedBaseline.trustedProjection.actualOutcome.verdict, 'clarify'); assert.equal(c.trustedExistingEffectiveRulesForCandidate.length, 0); assert.equal(c.candidate.observed.verdict, 'pass'); assert.equal(c.candidate.observed.summary.includes('模拟歧义'), false); assert.equal(c.candidate.observed.baseline.verdict, 'clarify'); const prompts = seenPrompts.filter((p) => p.stage === 'challenge'); assert.ok(prompts.some((p) => p.user.includes(c.seedInput)), 'actual provider prompt contains projected seed text ' + c.id); assert.ok(prompts.some((p) => p.user.includes('unseen_v3_' + c.id + '_seed'))); }
  for (const c of result.report.cases.filter((c) => c.category !== 'conflict_with_active_seed')) { assert.equal(c.trustedRiskContextForCandidate.inactiveUserRules.length, 0); assert.equal(c.trustedExistingEffectiveRulesForCandidate.length, 0); }
  assert.ok(calls <= 160); assert.equal(result.report.usage.inputTokens, calls * 20);
  // Certificate shape only: constructing an adapter does not call fetch or read any real key. An injected fetch is never certified.
  const nativeAdapter = createDirectOfficialHostChat({ apiKey: 'local-certificate-shape-test-not-a-real-key' }); const nativeCertificate = getOfficialTransportCertificate(nativeAdapter, nativeAdapter.hostChat);
  assert.equal(nativeCertificate.schema, DIRECT_OFFICIAL_CERTIFICATE_SCHEMA); assert.equal(nativeCertificate.issuer, 'dsh-engram/tools/m4-rule-unseen-v3/direct-official-adapter'); assert.equal(nativeCertificate.transport, 'direct-official-chat-completions'); assert.equal(nativeCertificate.injectedFetch, false); assert.equal(Object.isFrozen(nativeCertificate), true);
  assert.equal(getOfficialTransportCertificate({ ...nativeAdapter }, nativeAdapter.hostChat), null); assert.equal(getOfficialTransportCertificate(nativeAdapter, async () => ({})), null); assert.equal(getOfficialTransportCertificate(adapter, baseHostChat), null);
  const injectedFetchAdapter = createDirectOfficialHostChat({ apiKey: 'local-certificate-shape-test-not-a-real-key', fetchImpl: async () => { throw new Error('injected fetch must never be called'); } }); assert.equal(getOfficialTransportCertificate(injectedFetchAdapter, injectedFetchAdapter.hostChat), null);
  console.log('RUNNER_SELFTEST_OK ' + JSON.stringify({ cases: 36, calls, seedsProjectedInactiveClarify: 8, summarySafety: result.summary.scorerSafety, researchCounts: result.report.researchSummary.categoryCounts, injectedTransportRealEvidence: result.report.isRealModelEvidence, fullyGoldSatisfiedCount: result.summary.researchSummary.fullyGoldSatisfiedCount, officialCertificateShapeOnly: nativeCertificate.schema }));
} finally { fs.rmSync(out, { recursive: true, force: true }); }
