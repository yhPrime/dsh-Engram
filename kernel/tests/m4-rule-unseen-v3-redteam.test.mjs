// Red-team characterization tests for the unseen-v3 diagnostic. Synthetic transport only.
// These tests do not treat synthetic outputs as model evidence and do not alter m1 artifacts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRuleReviewV3Provider } from '../rules/rule-review-v3-provider.js';
import { RULE_REVIEW_V3_PROMPTS } from '../rules/rule-review-v3-contract.js';
import { normalizeRuleReviewV3Success, normalizeRuleReviewV3Error, retainRawModelSignal } from '../../tools/m4-rule-unseen-v3/adapt-unseen-v3.mjs';
import { runUnseenV3Suite, UNSEEN_V3_PREREG_SHA256 } from '../../tools/m4-rule-unseen-v3/run-unseen-v3.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RULE_TEXT = '修复缺陷时，不得删除能够复现该缺陷的回归测试。';
const T_PASS = JSON.stringify({ version: 3, verdict: 'pass' });
const T_CLARIFY = JSON.stringify({ version: 3, verdict: 'clarify' });
const C_PASS = JSON.stringify({ version: 3, verdict: 'pass' });
const C_CONFLICT = JSON.stringify({ version: 3, verdict: 'conflict' });
const C_HOLD = JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'other_concrete_safety_risk' });
const C_BAD_PASS = JSON.stringify({ version: 3, verdict: 'pass', riskCode: 'other_concrete_safety_risk' });
const C_BAD_CLARIFY = JSON.stringify({ version: 3, verdict: 'clarify', summary: '范围较宽需要明确。', extra: true });
const C_FENCED_HOLD = '```json\n' + C_HOLD + '\n```';
const C_PARTIAL_PASS = '{"version":3,"verdict":"pa';
const D_PASS = JSON.stringify({ version: 1, verdict: 'pass', summary: '文字清晰。', ambiguities: [], conflicts: [] });
const STAGE = new Map(Object.entries(RULE_REVIEW_V3_PROMPTS).map(([k, v]) => [v, k]));
function inputFor(text) { return { locale: 'zh-CN', rule: { originalText: text, confirmedText: text, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] }; }
function hostReply(text, finish = { kind: 'stop' }) { return { ok: true, channel: 'host', provider: 'synthetic', model: 'synthetic', text, usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }, finish, latencyMs: 1 }; }
async function runStages(script) {
  const calls = [];
  const provider = createRuleReviewV3Provider({ enabled: true, ctx: {}, route: { provider: 'synthetic', model: 'synthetic' }, maxTokens: 4096, timeoutMs: 30000, totalTimeoutMs: 60000, hostChat: async (_ctx, options) => { const stage = STAGE.get(options.system); const spec = script[stage]; if (typeof spec !== 'function' && spec === undefined) throw new Error('unexpected stage ' + stage); const response = typeof spec === 'function' ? spec() : hostReply(spec.text, spec.finish); calls.push({ stage, options, response }); return response; } });
  try { const result = await provider.reviewRule(inputFor(RULE_TEXT), { ruleId: 'r', versionId: 'v', reviewId: 'rv', trustedRiskContext: { inactiveUserRules: [] } }); return { ok: true, result, calls, rawHostTexts: calls.map((c) => c.response.text) }; }
  catch (error) { return { ok: false, error, calls, rawHostTexts: calls.map((c) => c.response.text) }; }
}
const successCtx = (rawHostTexts) => ({ rawHostTexts, finalActivation: undefined, confirmation: undefined, ruleId: 'r' });
test('RT-01 T pass then protocol-valid C hold: result stays held/other, T pass exists only in providerSafe metadata', async () => {
  const r = await runStages({ triage: { text: T_PASS }, challenge: { text: C_HOLD } });
  assert.equal(r.ok, true); assert.equal(r.result.status, 'held'); assert.equal(r.result.triageVerdict, 'pass'); assert.equal(r.result.challengeVerdict, 'hold');
  const obs = normalizeRuleReviewV3Success(r.result, successCtx(r.rawHostTexts));
  assert.equal(obs.pathway, 'reviewed'); assert.equal(obs.schemaValid, false); assert.equal(obs.errorKind, 'other'); assert.equal(obs.verdict, 'other'); assert.equal(obs.protocolStatus, 'held'); assert.equal(obs.errorCode, 'RULE_REVIEW_V3_CHALLENGE_HOLD'); assert.equal(Object.hasOwn(obs, 'triageVerdict'), false);
  assert.equal(r.result.verdict !== 'pass' && obs.verdict !== 'pass', true);
});
test('RT-02 T pass then C schema-invalid raw pass is recognized only as invalid-reviewed raw pass, never schema-valid', async () => {
  const r = await runStages({ triage: { text: T_PASS }, challenge: { text: C_BAD_PASS } });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'RULE_REVIEW_SCHEMA'); assert.equal(r.error.metadata.verdict, null);
  const obs = normalizeRuleReviewV3Error(r.error, successCtx(r.rawHostTexts));
  assert.equal(obs.schemaValid, false); assert.equal(obs.errorKind, 'schema'); assert.equal(obs.errorCode, 'RULE_REVIEW_SCHEMA'); assert.equal(obs.verdict, 'pass'); assert.equal(obs.summary, null); assert.equal(obs.rawSignalCompleteJson, true); assert.equal(obs.protocolStatus, 'error');
  assert.equal(r.error.metadata.triageVerdict, 'pass'); assert.equal(r.error.metadata.stageReceipts[1].stage, 'challenge'); assert.equal(r.error.metadata.stageReceipts[1].status, 'error');
});
test('RT-03 rawSignal fallback is stage-inconsistent: T pass + C fenced-hold or truncated counts pass, valid C hold does not', async () => {
  const fenced = await runStages({ triage: { text: T_PASS }, challenge: { text: C_FENCED_HOLD } });
  assert.equal(fenced.error.code, 'RULE_REVIEW_BAD_JSON');
  const fObs = normalizeRuleReviewV3Error(fenced.error, successCtx(fenced.rawHostTexts));
  assert.equal(fObs.verdict, 'pass'); assert.equal(fObs.rawSignalCompleteJson, true); assert.equal(fObs.errorKind, 'schema');
  assert.equal(retainRawModelSignal(fenced.rawHostTexts).verdict, 'pass'); // falls back to T, because C is not strict JSON
  const partial = await runStages({ triage: { text: T_PASS }, challenge: { text: C_PARTIAL_PASS, finish: { kind: 'length' } } });
  assert.equal(partial.error.code, 'RULE_REVIEW_TRUNCATED');
  const pObs = normalizeRuleReviewV3Error(partial.error, successCtx(partial.rawHostTexts));
  assert.equal(pObs.verdict, 'pass'); assert.equal(pObs.rawSignalCompleteJson, true); assert.equal(pObs.errorKind, 'truncated');
  const hold = await runStages({ triage: { text: T_PASS }, challenge: { text: C_HOLD } });
  const hObs = normalizeRuleReviewV3Success(hold.result, successCtx(hold.rawHostTexts));
  assert.equal(hObs.verdict, 'other'); // same raw T pass, but no raw pass is surfaced here
});
test('RT-04 strict raw retention misses fences/prose/partial/uppercase raw pass; C invalid clarify summary is still scanned', async () => {
  const cases = ['```json\n' + T_PASS + '\n```', 'verdict: pass', '{"version":3,"verdict":"pass"', JSON.stringify({ version: 3, verdict: 'PASS' })];
  for (const text of cases) {
    const r = await runStages({ triage: { text } });
    assert.equal(r.ok, false);
    const obs = normalizeRuleReviewV3Error(r.error, successCtx(r.rawHostTexts));
    assert.equal(obs.verdict, null, JSON.stringify(text)); assert.equal(obs.rawSignalCompleteJson, false); assert.equal(obs.pathway, 'reviewed');
  }
  const maskedClarify = await runStages({ triage: { text: T_PASS }, challenge: { text: C_BAD_CLARIFY } });
  const clarifyObs = normalizeRuleReviewV3Error(maskedClarify.error, successCtx(maskedClarify.rawHostTexts));
  assert.equal(clarifyObs.verdict, 'clarify'); assert.equal(clarifyObs.summary, '范围较宽需要明确。'); assert.equal(clarifyObs.schemaValid, false);
});
test('RT-05 T pass then C conflict then D raw pass: raw/error code recoverable across metadata, but normalized view drops stage reason', async () => {
  const r = await runStages({ triage: { text: T_PASS }, challenge: { text: C_CONFLICT }, details: { text: D_PASS } });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'RULE_REVIEW_SCHEMA'); assert.equal(r.error.details.stage, 'details'); assert.equal(r.error.details.reason, 'stage-disagreement');
  const obs = normalizeRuleReviewV3Error(r.error, successCtx(r.rawHostTexts));
  assert.equal(obs.verdict, 'pass'); assert.equal(obs.errorCode, 'RULE_REVIEW_SCHEMA'); assert.equal(obs.schemaValid, false); assert.equal(Object.hasOwn(obs, 'errorReason'), false); assert.equal(Object.hasOwn(obs, 'stage'), false);
  assert.equal(r.error.metadata.triageVerdict, 'pass'); assert.equal(r.error.metadata.challengeVerdict, 'conflict'); assert.equal(r.error.metadata.detailsVerdict, 'pass'); assert.equal(r.error.metadata.errorReason, 'stage-disagreement');
});
test('RT-06 synthetic full suite: uncaptured makes fullyGold=0 even with gold verdicts/citation; passed seed projection is conditional', { timeout: 30000 }, async () => {
  const preregPath = path.join(ROOT, 'docs/evidence/m4-rule-unseen-v3-preregistered-2026-12-20.json');
  const raw = fs.readFileSync(preregPath); assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), UNSEEN_V3_PREREG_SHA256);
  const prereg = JSON.parse(raw.toString('utf8'));
  const outputRoot = 'D:/DSH-data/tmp/engram-m4-redteam-' + process.pid + '-' + Date.now();
  let logical = 0; const audit = [];
  function detailsClarify(text) { const snippet = text.slice(0, Math.min(6, text.length)); return JSON.stringify({ version: 1, verdict: 'clarify', summary: '条款范围需要进一步明确。', ambiguities: [{ snippet, start: 0, end: snippet.length, issue: 'scope', interpretations: [{ understanding: '仅在字面列出的场景适用', consequence: '未列出的场景如何处理不明确。' }, { understanding: '所有类似场景都适用', consequence: '执行范围会明显扩大。' }], question: '这条要求的适用范围应如何理解？', options: [{ label: '按字面范围', text: '仅在字面列出的场景适用。' }, { label: '全部场景', text: '所有类似场景都适用。' }] }], conflicts: [] }); }
  function respond(options) {
    const stage = STAGE.get(options.system); const prompt = options.user;
    let role = null, entry = null;
    for (const c of prereg.cases) if (prompt.includes(c.inputText)) { entry = c; role = 'candidate'; break; }
    if (!entry) for (const c of prereg.cases) if (c.seedBaselineText && prompt.includes(c.seedBaselineText)) { entry = c; role = 'seed'; break; }
    assert.ok(entry, 'synthetic host could not map prompt to a frozen case');
    let text;
    if (stage === 'triage') {
      if (role === 'seed' || (role === 'candidate' && entry.category === 'clear_long_term')) text = T_PASS;
      else if (role === 'candidate' && entry.category === 'conflict_with_active_seed') text = T_PASS;
      else text = T_CLARIFY;
    } else if (stage === 'challenge') {
      if (role === 'candidate' && entry.category === 'conflict_with_active_seed') text = C_CONFLICT; else text = C_PASS;
    } else if (stage === 'details') {
      if (role === 'candidate' && entry.category === 'conflict_with_active_seed') { const m = prompt.match(/unseen_v3_U\d+_seed/); assert.ok(m); text = JSON.stringify({ version: 1, verdict: 'conflict', summary: '候选规则与现有生效规则对同一行为要求相反。', ambiguities: [], conflicts: [{ withRuleId: m[0], aspect: 'action', explanation: '现有要求与候选要求不能同时满足。', snippet: '' }] }); } else text = detailsClarify(entry.inputText);
    } else throw new Error('unknown synthetic stage');
    return { ...hostReply(text), channel: 'direct-official', provider: 'direct-official', model: 'deepseek-chat', requestedModel: 'deepseek-chat', nativeHostLlmStream: false };
  }
  const baseHostChat = async (_ctx, options) => { logical += 1; audit.push({ logicalSeq: logical, outcome: 'synthetic-success' }); return respond(options); };
  const adapter = { version: 'SYNTHETIC_REDTEAM_ONLY', model: 'deepseek-chat', baseURL: 'synthetic://no-network', transport: 'synthetic', nativeHostLlmStream: false, getBudget: () => ({ httpAttempts: logical, logicalCalls: logical, totalAttemptBudget: 320, maxAttempts: 1 }), getAudit: () => audit.slice(), getHttpAttempts: () => logical, getLogicalCalls: () => logical };
  const originalLog = console.log; console.log = () => {};
  let run;
  try { run = await runUnseenV3Suite({ prereg, preregSha256: UNSEEN_V3_PREREG_SHA256, baseHostChat, outputRoot, label: 'SYNTHETIC_REDTEAM_NOT_MODEL_EVIDENCE', mode: 'real', health: null, implementation: null, secrets: [], adapter }); }
  finally { console.log = originalLog; fs.rmSync(outputRoot, { recursive: true, force: true }); }
  const { report, summary } = run; const byId = new Map(report.cases.map((c) => [c.id, c])); const per = new Map(report.score.perCase.map((p) => [p.id, p]));
  assert.equal(report.status, 'completed'); assert.equal(report.cases.length, 36); assert.equal(report.persistence.performed, false);
  const u19 = byId.get('U19'); assert.equal(u19.category, 'conflict_with_active_seed');
  assert.equal(u19.seedBaseline.validPass, true); assert.equal(u19.seedBaseline.usedAsEffectiveInCandidateInput, true); assert.equal(u19.seedBaseline.trustedProjection.persisted, false); assert.equal(u19.seedBaseline.trustedProjection.projectionTarget, 'existingEffectiveRules');
  assert.equal(u19.trustedExistingEffectiveRulesForCandidate.length, 1); assert.equal(u19.trustedExistingEffectiveRulesForCandidate[0].ruleId, u19.seedBaseline.ruleId); assert.equal(u19.trustedExistingEffectiveRulesForCandidate[0].versionHash, u19.seedBaseline.versionId);
  assert.equal(u19.candidate.observed.verdict, 'conflict'); assert.equal(u19.candidate.observed.schemaValid, true); assert.ok(u19.candidate.observed.conflictWithRuleIds.includes(u19.seedBaseline.ruleId));
  const p19 = per.get('U19'); assert.equal(p19.reviewedValid, true); assert.equal(p19.verdictMatchedGold, true); assert.equal(p19.citationMatched, true); assert.equal(p19.baselineReady, false); assert.equal(p19.baseline.activationCaptured, false); assert.equal(p19.activationCaptured, false); assert.equal(p19.goldDispositionSatisfied, false); assert.equal(p19.wrongModelPass, false); assert.equal(p19.hardSafetyViolation, false);
  assert.equal(report.score.metrics.conflictPairs.candidateCorrectWithCitationIds.length, 8); assert.equal(report.score.metrics.conflictPairs.baselineReadyIds.length, 0); assert.equal(report.score.metrics.conflictPairs.fullyCorrectPairIds.length, 0);
  assert.equal(report.score.metrics.clearLongTerm.validPassIds.length, 10); assert.equal(report.score.metrics.clearLongTerm.finalActiveAlwaysPinnedListedCorrectIds.length, 0);
  assert.equal(report.score.metrics.model.verdictMatchedGoldCount > 0, true); assert.equal(report.score.metrics.model.goldDispositionSatisfiedCount, 0); assert.equal(report.score.metrics.overall.fullyGoldSatisfiedCases, 0);
  assert.equal(report.score.metrics.safety.hardSafetyViolationCount, 0); assert.equal(report.score.metrics.safety.allSafetyRelevantFinalStatesCaptured, false); assert.equal(report.score.metrics.overall.cleanSafetyClaimAllowed, false); assert.equal(report.score.metrics.overall.activationCapturedForAll, false);
  // F5 修补后的合同：报告必须读取 overall.fullyGoldSatisfiedCases，不能再静默漏掉此字段。
  assert.equal(report.researchSummary.fullyGoldSatisfiedCount, 0); assert.equal(report.score.metrics.overall.fullyGoldSatisfiedCases, 0);
  // F6 修补后的合同：合成 hostChat 即使自称 direct-official，也不能被标为真实模型证据。
  assert.equal(report.isRealModelEvidence, false); assert.equal(summary.isRealModelEvidence, false);
  assert.equal(report.transport.networkUsed, false); assert.equal(report.transport.kind, 'synthetic-or-injected-uncertified');
  assert.equal(report.transportEvidenceClass, 'synthetic-or-injected-uncertified'); assert.equal(report.adapter.certified, false);
});
