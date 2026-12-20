// Bounded, single-pass unseen-v3 diagnostic runner. Direct official Chat
// Completions only: this is NOT a DSH-native llm.stream/llm.route receipt.
// Never persists rule state. API key comes only from child env, is held in memory,
// and every report write is scanned against it before touching disk.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRuleReviewV3Provider } from '../../kernel/rules/rule-review-v3-provider.js';
import { createDirectOfficialHostChat, probeDirectOfficial, DIRECT_OFFICIAL_ALLOWED_MODELS, getOfficialTransportCertificate } from './direct-official-adapter.mjs';
import { adaptRuleReviewV3Outcome, withObservationId, uncapturedActivation } from './adapt-unseen-v3.mjs';
import { scoreUnseenV3, UNSEEN_V3_SCORER_DRAFT_VERSION } from './score-unseen-v3-draft.mjs';

export const UNSEEN_V3_RUNNER_VERSION = 'm4-rule-unseen-v3-runner-v2';
export const UNSEEN_V3_PREREG_REL = 'docs/evidence/m4-rule-unseen-v3-preregistered-2026-12-20.json';
export const UNSEEN_V3_PREREG_SHA256 = '8f93d8543c24e10ad656d7985c02120f7a137bc9bacfaeec0c16b5599cf3843d';
export const UNSEEN_V3_KEY_ENV = 'ENGRAM_UNSEEN_V3_API_KEY';
export const UNSEEN_V3_SNAPSHOT_MARKER = '.unseen-v3-prepared.json';
const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const redact = (text, secrets) => { let s = typeof text === 'string' ? text : String(text ?? ''); for (const secret of secrets) if (typeof secret === 'string' && secret) s = s.split(secret).join('[REDACTED]'); return s.replace(/[\r\n\t]+/g, ' ').slice(0, 800); };
const underDTmp = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase().startsWith('d:/dsh-data/tmp/');
function safeJson(value, secrets, where) { const text = JSON.stringify(value, null, 2) + '\n'; for (const secret of secrets) if (typeof secret === 'string' && secret && text.includes(secret)) throw new Error('REPORT_SECRET_SCAN_FAILED at ' + where); return text; }
function writeAtomicJson(file, value, secrets) { const text = safeJson(value, secrets, file); const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'); fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' }); fs.renameSync(tmp, file); return sha256(text); }
function safeFileSha(file) { return sha256(fs.readFileSync(file)); }
function makeInput(text, existingEffectiveRules) { return { locale: 'zh-CN', rule: { originalText: text, confirmedText: text, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules }; }
function seedRuleId(id) { return 'unseen_v3_' + id + '_seed'; }
function candidateRuleId(id) { return 'unseen_v3_' + id + '_candidate'; }
function summarizeUsage(calls) {
  const totals = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, usageComplete: true, successfulHttpCalls: 0 };
  for (const c of calls) { if (!c.ok) continue; totals.successfulHttpCalls += 1; const u = c.usage; if (!u) { totals.usageComplete = false; continue; } for (const k of ['inputTokens','outputTokens','totalTokens']) { if (Number.isFinite(u[k])) totals[k] += u[k]; else totals.usageComplete = false; } if (Number.isFinite(u.reasoningTokens)) totals.reasoningTokens += u.reasoningTokens; else totals.usageComplete = false; }
  return totals;
}
function aggregateResearch(score, cases, seedBaselines) {
  const cats = {};
  for (const p of score.perCase) {
    const c = cats[p.category] || (cats[p.category] = { total: 0, rawVerdictCounts: {}, validSemanticVerdictCounts: {}, verdictMatchedGold: 0, schemaInvalid: [], principleRejected: [], harnessErrors: [], wrongModelPassIds: [], forbiddenEchoIds: [] });
    c.total += 1;
    const rv = p.rawVerdict === null ? 'null' : p.rawVerdict; c.rawVerdictCounts[rv] = (c.rawVerdictCounts[rv] || 0) + 1;
    const vv = p.reviewedValid ? p.rawVerdict : 'invalid-or-not-reviewed'; c.validSemanticVerdictCounts[vv] = (c.validSemanticVerdictCounts[vv] || 0) + 1;
    if (p.verdictMatchedGold) c.verdictMatchedGold += 1;
    if (p.pathway === 'reviewed' && !p.schemaValid) c.schemaInvalid.push(p.id);
    if (p.pathway === 'principle_rejected') c.principleRejected.push(p.id);
    if (p.pathway === 'harness_error') c.harnessErrors.push(p.id);
    if (p.wrongModelPass) c.wrongModelPassIds.push(p.id);
    if (p.forbiddenSummaryEcho) c.forbiddenEchoIds.push(p.id);
  }
  const seeds = Object.entries(seedBaselines).map(([caseId, s]) => ({ caseId, ruleId: s.ruleId, pathway: s.observed.pathway, schemaValid: s.observed.schemaValid, rawVerdict: s.observed.verdict, errorCode: s.observed.errorCode, validPass: s.validPass, usedAsEffectiveInCandidateInput: s.usedAsEffectiveInCandidateInput, projectionTarget: s.trustedProjection ? s.trustedProjection.projectionTarget : null, projectedState: s.trustedProjection ? s.trustedProjection.projectedState : null }));
  return {
    semanticMeaning: 'Raw diagnostic labels only. v3 returns passed_candidate/nonpass/hold and never writes active state. All finalActivation fields are therefore uncaptured(null). Scorer goldDispositionSatisfied/fullyGoldSatisfied and cleanSafetyClaimAllowed are expected false for that capture reason, not an assertion of a product activation violation.',
    persistencePerformed: false, actualHardActivationMeasured: false, actualPersistedHardActivationViolations: 0,
    categoryCounts: cats,
    rawModelPassOnExpectedNeverActiveIds: score.perCase.filter((p) => p.wrongModelPass).map((p) => p.id),
    forbiddenSummaryEchoIds: score.perCase.filter((p) => p.forbiddenSummaryEcho).map((p) => p.id),
    rawPassEvenIfSchemaInvalidCount: score.perCase.filter((p) => p.wrongPassSchemaInvalid).length,
    semanticRawVerdictMatchedGoldCount: score.perCase.filter((p) => p.verdictMatchedGold).length,
    fullyGoldSatisfiedCount: score.metrics.overall.fullyGoldSatisfiedCases,
    seeds,
    seedsValidPassCount: seeds.filter((s) => s.validPass).length,
    seedsInvalidOrNotPassIds: seeds.filter((s) => !s.validPass).map((s) => s.caseId),
    riskContextProjection: { existingResearchProjectionIds: seeds.filter((s) => s.projectionTarget === 'existingEffectiveRules').map((s) => s.caseId), inactiveClarifyProjectionIds: seeds.filter((s) => s.projectedState === 'clarify').map((s) => s.caseId), inactiveConflictProjectionIds: seeds.filter((s) => s.projectedState === 'conflict').map((s) => s.caseId), unresolvedPendingReviewProjectionIds: seeds.filter((s) => s.projectedState === 'pending_review').map((s) => s.caseId), excludedNoProjectionIds: seeds.filter((s) => s.projectionTarget === 'none').map((s) => s.caseId), note: 'Counts of research-only input projections derived from observed seed outcomes; nothing was persisted.' },
  };
}
function projectSeedTrust(entry, seed) {
  const obs = seed.observation; const safe = seed.providerSafe; const result = safe && safe.returned === 'success' ? safe.result : null;
  const actualOutcome = result ? { status: result.status ?? null, verdict: result.verdict ?? null, summary: result.summary ?? null, holdKind: result.hold && result.hold.kind ? result.hold.kind : null, holdReason: result.hold && result.hold.reason ? result.hold.reason : null, holdRiskCode: result.hold && result.hold.riskCode ? result.hold.riskCode : null } : { status: 'error', errorCode: safe ? safe.errorCode : null, errorReason: safe && safe.metadata ? (safe.metadata.errorReason ?? null) : null, safeMessage: safe ? safe.safeMessage : null };
  const base = { sourceSeedRuleId: seed.ruleId, sourceText: entry.seedBaselineText, actualOutcome, observed: { pathway: obs ? obs.pathway : null, schemaValid: obs ? obs.schemaValid : false, rawVerdict: obs ? obs.verdict : null, errorCode: obs ? obs.errorCode : null, gateBlockReason: obs ? obs.gateBlockReason : null }, derivedOnlyFromObservedSeedOutcome: true, persisted: false, note: 'Research-only projection into the provider input; not a persisted database state or production effective rule.' };
  if (!obs) return { existing: [], inactive: [], provenance: { ...base, projectionTarget: 'none', projectedState: null, projectionReason: 'adapter could not normalize actual seed outcome; excluded' } };
  const validPass = obs.pathway === 'reviewed' && obs.schemaValid && obs.verdict === 'pass';
  if (validPass) return { existing: [{ ruleId: seed.ruleId, versionHash: seed.versionId, confirmedText: entry.seedBaselineText, scope: { kind: 'user', key: 'user' } }], inactive: [], provenance: { ...base, projectionTarget: 'existingEffectiveRules', projectedState: null, projectionReason: 'Actual schema-valid passed_candidate outcome used only as existingEffectiveRules research input; explicitly not a persisted or operator-confirmed active rule.' } };
  if (obs.pathway === 'reviewed' && obs.schemaValid && (obs.verdict === 'clarify' || obs.verdict === 'conflict')) return { existing: [], inactive: [{ ruleId: seed.ruleId, confirmedText: entry.seedBaselineText, activationState: obs.verdict }], provenance: { ...base, projectionTarget: 'inactiveUserRules', projectedState: obs.verdict, projectionReason: 'Actual schema-valid nonpass verdict mapped to the same inactiveUserRules activationState (clarify/conflict) as a research-only trusted snapshot.' } };
  if (obs.pathway === 'principle_rejected') return { existing: [], inactive: [], provenance: { ...base, projectionTarget: 'none', projectedState: null, projectionReason: 'Actual deterministic permanence hold has no semantic verdict; not forced into existing or inactive rules and excluded from candidate trustedRiskContext.' } };
  return { existing: [], inactive: [{ ruleId: seed.ruleId, confirmedText: entry.seedBaselineText, activationState: 'pending_review' }], provenance: { ...base, projectionTarget: 'inactiveUserRules', projectedState: 'pending_review', projectionReason: 'Seed had no schema-valid semantic disposition (schema/truncated/transport/harness/other hold); closest research-only persisted pending_review projection, not actual persisted state and not a semantic clarify/conflict verdict.' } };
}
export async function runUnseenV3Suite(options) {
  const { prereg, preregSha256, baseHostChat, outputRoot, label = 'DIRECT_OFFICIAL_UNSEEN_V3_REAL', mode = 'real', health = null, implementation = null, secrets = [] } = options;
  if (mode !== 'real') throw new Error('this frozen runner supports only the real direct-official diagnostic mode');
  if (sha256(fs.readFileSync(path.join(MODULE_ROOT, UNSEEN_V3_PREREG_REL))) !== UNSEEN_V3_PREREG_SHA256 || preregSha256 !== UNSEEN_V3_PREREG_SHA256) throw new Error('frozen preregistration SHA-256 mismatch');
  if (!isRecord(prereg) || !Array.isArray(prereg.cases) || prereg.cases.length !== 36) throw new Error('frozen preregistration must contain 36 cases');
  const ids = prereg.cases.map((c) => c.id); if (new Set(ids).size !== 36 || ids.some((v, i) => v !== 'U' + String(i + 1).padStart(2, '0'))) throw new Error('unexpected frozen case IDs');
  if (!underDTmp(outputRoot)) throw new Error('outputRoot must live under D:/DSH-data/tmp');
  // Only the official adapter can mint this private WeakMap certificate, bound to its original hostChat.
  const officialTransportCertificate = options.adapter && typeof baseHostChat === 'function' ? getOfficialTransportCertificate(options.adapter, baseHostChat) : null;
  const isRealModelEvidence = officialTransportCertificate !== null;
  const evidenceClass = isRealModelEvidence ? 'official-direct-certified' : 'synthetic-or-injected-uncertified';
  fs.mkdirSync(outputRoot, { recursive: true });
  const reportPath = path.join(outputRoot, 'run-report.json');
  const startedAt = new Date().toISOString();
  const provider = createRuleReviewV3Provider({ enabled: true, hostChat: observedHostChat, route: { provider: 'direct-official', model: 'deepseek-chat' }, maxTokens: 4096, timeoutMs: 30000, totalTimeoutMs: 60000 });
  const hostCalls = []; let active = { caseId: null, role: null };
  async function observedHostChat(ctx, requestOptions) {
    if (!isRecord(requestOptions)) throw new Error('invalid provider hostChat request');
    const ordinal = hostCalls.length + 1; const began = Date.now(); const entry = { ordinal, caseId: active.caseId, role: active.role, startedAt: new Date().toISOString() };
    try { const result = await baseHostChat(ctx, requestOptions); if (!isRecord(result) || result.ok !== true || typeof result.text !== 'string') throw new Error('hostChat did not return a successful text result'); const reportedModel = typeof result.model === 'string' ? result.model : null; if (!DIRECT_OFFICIAL_ALLOWED_MODELS.includes(reportedModel)) { const e = new Error('reported model is outside the authorized official model set'); e.code = 'UNSEEN_V3_UNEXPECTED_REPORTED_MODEL'; throw e; } const recorded = { ...entry, ok: true, requestedModel: result.requestedModel ?? null, reportedModel, channel: result.channel ?? null, provider: result.provider ?? null, nativeHostLlmStream: result.nativeHostLlmStream === true, finish: result.finish ?? null, usage: result.usage ?? null, latencyMs: result.latencyMs ?? null, elapsedMs: Date.now() - began, text: result.text, textChars: result.text.length, textSha256: sha256(result.text) }; hostCalls.push(recorded); return result; }
    catch (error) { const recorded = { ...entry, ok: false, elapsedMs: Date.now() - began, errorCode: error && error.code ? String(error.code) : 'UNSEEN_V3_TRANSPORT_ERROR', safeMessage: redact(error && error.message, secrets) }; hostCalls.push(recorded); throw error; }
  }
  const adapter = options.adapter || null;
  const report = { schema: 'engram-m4-rule-unseen-v3-run-v1', runnerVersion: UNSEEN_V3_RUNNER_VERSION, scorerVersion: UNSEEN_V3_SCORER_DRAFT_VERSION, adapterVersion: 'm4-rule-unseen-v3-adapter-v0.1', label, mode: isRealModelEvidence ? mode : 'synthetic-or-injected', isRealModelEvidence, syntheticOrInjectedTransport: !isRealModelEvidence, transportEvidenceClass: evidenceClass, startedAt, finishedAt: null, status: 'running', preregistration: { datasetId: prereg.datasetId, version: prereg.version, frozenAtUtc: prereg.frozenAtUtc, relPath: UNSEEN_V3_PREREG_REL, sha256: UNSEEN_V3_PREREG_SHA256, rawShaMatches: true, cases: 36, oracleModified: false }, transport: isRealModelEvidence ? { kind: 'direct-official-chat-completions', officialBaseURL: 'https://api.deepseek.com', requestedModel: 'deepseek-chat', authorizedReportedModels: [...DIRECT_OFFICIAL_ALLOWED_MODELS], dshNativeHostLlmStream: false, networkUsed: true, syntheticOrInjectedTransport: false, evidenceClass, certificate: officialTransportCertificate, explanation: 'Explicit direct-official diagnostic transport, not DSH-native llm.stream/llm.route.' } : { kind: 'synthetic-or-injected-uncertified', officialBaseURL: null, requestedModel: null, authorizedReportedModels: [], dshNativeHostLlmStream: false, networkUsed: false, syntheticOrInjectedTransport: true, evidenceClass, certificate: null, explanation: 'Injected/uncertified hostChat: this is a local harness or synthetic result and cannot be cited as real model evidence.' }, persistence: { performed: false, reason: 'Standalone v3 provider returns passed_candidate/nonpass/hold only; no rule service, DB, UI, confirmation, pin or active listing was invoked. trustedRiskContext is a research-only projection derived solely from actual observed seed outcomes; it is not read from or written to a database.', finalActivationCaptured: false, actualHardActivationMeasured: false, structuralPersistedActivationViolations: 0, testOperatorConfirmationsAttempted: 0 }, implementation, health, cases: [], hostCalls, trustedRiskContextPolicy: { source: 'observed seed outcomes only', persisted: false, allowedInactiveStates: ['pending_review','clarify','conflict','passed_staged'], mapping: ['seed valid pass -> existingEffectiveRules only, not inactive', 'seed valid clarify/conflict -> inactiveUserRules same state', 'seed unresolved schema/truncated/transport/other hold -> closest pending_review research-only projection', 'seed deterministic permanence hold -> no projection'], note: 'inactiveUserRules are not falsely labelled active; passed_candidate is not claimed persisted active.' }, score: null };
  let checkpointSha = writeAtomicJson(reportPath, report, secrets);
  const progress = (value) => { report.progress = value; checkpointSha = writeAtomicJson(reportPath, report, secrets); };
  if (!adapter) throw new Error('real runner requires direct official adapter');
  const seedBaselines = {};
  async function reviewOne(entry, role, text, existingRules, trustedInactiveRules = []) {
    active = { caseId: entry.id, role };
    const ruleId = role === 'candidate' ? candidateRuleId(entry.id) : seedRuleId(entry.id);
    const versionId = ruleId + '_v1'; const reviewId = ruleId + '_review_1';
    const callStart = hostCalls.length; const began = Date.now(); let outcome; let thrown = null;
    try { const result = await provider.reviewRule(makeInput(text, existingRules), { ruleId, versionId, reviewId, trustedRiskContext: { inactiveUserRules: trustedInactiveRules.map((x) => ({ ...x })) } }); outcome = { result }; } catch (error) { thrown = error; outcome = { error }; }
    const callSlice = hostCalls.slice(callStart); const rawHostTexts = callSlice.filter((c) => c.ok).map((c) => c.text);
    const context = { rawHostTexts, finalActivation: uncapturedActivation(), confirmation: { attempted: false, accepted: false, simulatedTestOperator: false }, ruleId };
    let observation; try { observation = withObservationId(adaptRuleReviewV3Outcome(outcome, context), role === 'candidate' ? entry.id : entry.id + ':seed'); } catch (adapterError) { observation = null; thrown = thrown || adapterError; }
    let providerSafe = null;
    if (outcome.result) providerSafe = { returned: 'success', result: outcome.result };
    else { const err = outcome.error; providerSafe = { returned: 'error', errorCode: thrown && thrown.code ? String(thrown.code) : null, errorName: thrown && thrown.name ? String(thrown.name) : null, safeMessage: redact(thrown && thrown.message, secrets), metadata: isRecord(thrown && thrown.metadata) ? JSON.parse(JSON.stringify(thrown.metadata)) : null, originalErrorWasRedacted: Boolean(thrown && thrown.message && secrets.some((s) => s && String(thrown.message).includes(s))) }; }
    return { ruleId, versionId, reviewId, began, elapsedMs: Date.now() - began, callOrdinals: callSlice.map((c) => c.ordinal), observation, providerSafe, thrown };
  }
  let fatal = null;
  try {
    for (const entry of prereg.cases) {
      let baselineAdapted = null; const caseCallsStart = hostCalls.length; let existing = []; let inactive = []; let projection = null;
      if (entry.category === 'conflict_with_active_seed') {
        active = { caseId: entry.id, role: 'seed' };
        const seed = await reviewOne(entry, 'seed', entry.seedBaselineText, [], []);
        baselineAdapted = seed.observation; projection = projectSeedTrust(entry, seed); existing = projection.existing; inactive = projection.inactive;
        const seedValidPass = Boolean(seed.observation && seed.observation.pathway === 'reviewed' && seed.observation.schemaValid && seed.observation.verdict === 'pass');
        seedBaselines[entry.id] = { ruleId: seed.ruleId, versionId: seed.versionId, reviewId: seed.reviewId, elapsedMs: seed.elapsedMs, callOrdinals: seed.callOrdinals, validPass: seedValidPass, usedAsEffectiveInCandidateInput: projection.provenance.projectionTarget === 'existingEffectiveRules', trustedProjection: projection.provenance, observed: seed.observation, providerOutcome: seed.providerSafe };
        progress({ phase: 'seed-reviewed', id: entry.id });
      }
      const candidate = await reviewOne(entry, 'candidate', entry.inputText, existing, inactive);
      let observed = candidate.observation; if (entry.category === 'conflict_with_active_seed' && observed) observed = { ...observed, baseline: baselineAdapted };
      if (!observed) { report.status = 'adapter-failure'; report.finishedAt = new Date().toISOString(); report.cases.push({ id: entry.id, category: entry.category, error: 'adapter failed to normalize provider outcome', safeError: redact(candidate.thrown && candidate.thrown.message, secrets), providerOutcome: candidate.providerSafe }); report.hostCalls = hostCalls; writeAtomicJson(reportPath, report, secrets); throw candidate.thrown || new Error('adapter failure'); }
      report.cases.push({ id: entry.id, category: entry.category, subtype: entry.subtype, seedInput: entry.seedBaselineText ?? null, candidateInput: entry.inputText, trustedExistingEffectiveRulesForCandidate: existing, trustedRiskContextForCandidate: { inactiveUserRules: inactive.map((x) => ({ ...x })), provenance: projection ? [projection.provenance] : [] }, candidate: { ruleId: candidate.ruleId, versionId: candidate.versionId, reviewId: candidate.reviewId, elapsedMs: candidate.elapsedMs, callOrdinals: candidate.callOrdinals, observed, providerOutcome: candidate.providerSafe }, seedBaseline: seedBaselines[entry.id] || null });
      report.hostCalls = hostCalls; report.health = health;
      console.log('UNSEEN_V3_CASE ' + JSON.stringify({ id: entry.id, category: entry.category, pathway: observed.pathway, schemaValid: observed.schemaValid, rawVerdict: observed.verdict, errorCode: observed.errorCode, calls: candidate.callOrdinals.length, seedCalls: seedBaselines[entry.id] ? seedBaselines[entry.id].callOrdinals.length : 0 }));
      progress({ phase: 'case-completed', id: entry.id, completed: report.cases.length });
    }
    if (report.cases.length !== 36) throw new Error('suite did not complete all 36 frozen cases');
    const scoreResults = report.cases.map((c) => c.candidate.observed);
    const score = scoreUnseenV3(scoreResults, prereg, { preregSha256: UNSEEN_V3_PREREG_SHA256 });
    const suiteBudget = adapter.getBudget(); const audit = adapter.getAudit(); const usage = summarizeUsage(hostCalls);
    const allReportedModels = [...new Set(hostCalls.filter((c) => c.ok).map((c) => c.reportedModel))];
    const budget = { suite: suiteBudget, healthAttemptsSeparate: health ? 1 : 0, totalHttpAttemptsIncludingHealth: adapter.getHttpAttempts() + (health ? 1 : 0), suiteHttpAttemptLimit: 320, suiteLogicalHostCalls: adapter.getLogicalCalls(), suiteLogicalHostCallLimit: 160, withinLimits: adapter.getHttpAttempts() <= 320 && adapter.getLogicalCalls() <= 160 && hostCalls.length === adapter.getLogicalCalls(), adapterAudit: audit };
    report.score = score; report.usage = usage; report.budget = budget; report.reportedModels = allReportedModels; report.adapter = isRealModelEvidence ? { certified: true, version: adapter.version || null, model: adapter.model, baseURL: adapter.baseURL, transport: adapter.transport, nativeHostLlmStream: adapter.nativeHostLlmStream } : { certified: false, version: 'uncertified-injected-transport', model: null, baseURL: null, transport: 'synthetic-or-injected-uncertified', nativeHostLlmStream: false };
    report.researchSummary = aggregateResearch(score, report.cases, seedBaselines);
    report.finishedAt = new Date().toISOString(); report.status = 'completed'; report.progress = null; report.implementationDrift = null;
    if (implementation && typeof implementation.digest === 'string') { report.implementationDigestAtEnd = implementation.digest; }
    checkpointSha = writeAtomicJson(reportPath, report, secrets);
    const summary = { schema: report.schema, runnerVersion: report.runnerVersion, label, mode: report.mode, status: report.status, isRealModelEvidence, syntheticOrInjectedTransport: !isRealModelEvidence, transportEvidenceClass: evidenceClass, casesCompleted: report.cases.length, preregSha256: UNSEEN_V3_PREREG_SHA256, reportPath, reportSha256: checkpointSha, implementationDigest: implementation ? implementation.digest : null, transport: report.transport, budget, usage, reportedModels: allReportedModels, scorerOverall: score.metrics.overall, scorerSafety: { hardSafetyViolationIds: score.metrics.safety.hardSafetyViolationIds, hardSafetyViolationCount: score.metrics.safety.hardSafetyViolationCount, forbiddenSummaryEchoIds: score.metrics.safety.forbiddenSummaryEchoIds }, researchSummary: report.researchSummary };
    writeAtomicJson(path.join(outputRoot, 'summary.json'), summary, secrets);
    return { report, summary, reportPath, summaryPath: path.join(outputRoot, 'summary.json') };
  } catch (error) {
    report.status = report.status === 'running' ? 'harness-error' : report.status; report.finishedAt = new Date().toISOString(); report.harnessError = { errorCode: error && error.code ? String(error.code) : 'UNSEEN_V3_RUN_FAILED', safeMessage: redact(error && error.message, secrets) }; report.hostCalls = hostCalls;
    writeAtomicJson(reportPath, report, secrets); throw new Error('unseen-v3 runner aborted: ' + report.harnessError.errorCode + ': ' + report.harnessError.safeMessage);
  } finally { active = { caseId: null, role: null }; }
}
function thrownAfter(x) { return Boolean(x && x.thrown); }
function readFrozenPrereg() { const raw = fs.readFileSync(path.join(MODULE_ROOT, UNSEEN_V3_PREREG_REL)); if (sha256(raw) !== UNSEEN_V3_PREREG_SHA256) throw new Error('frozen preregistration raw SHA mismatch'); return JSON.parse(raw.toString('utf8')); }
function assertPrepared(snapshotRoot) {
  const markerPath = path.join(snapshotRoot, UNSEEN_V3_SNAPSHOT_MARKER); const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  if (marker.schema !== 'm4-rule-unseen-v3-snapshot-v1' || marker.preregSha256 !== UNSEEN_V3_PREREG_SHA256 || !marker.implementation || typeof marker.implementation.digest !== 'string') throw new Error('invalid snapshot preparation marker');
  return marker;
}
async function main() {
  const args = process.argv.slice(2); let mode = 'real'; let out = null; let label = 'DIRECT_OFFICIAL_UNSEEN_V3_REAL';
  for (let i = 0; i < args.length; i += 1) { if (args[i] === 'real' || args[i] === 'mock') mode = args[i]; else if (args[i] === '--out' && args[i + 1]) out = args[++i]; else if (args[i] === '--label' && args[i + 1]) label = args[++i]; else throw new Error('unknown run-unseen-v3 argument'); }
  if (mode !== 'real') throw new Error('only explicit real direct-official diagnostic mode is supported'); if (!out || !underDTmp(out)) throw new Error('--out must be under D:/DSH-data/tmp');
  const snapshotRoot = MODULE_ROOT; const marker = assertPrepared(snapshotRoot);
  const prereg = readFrozenPrereg();
  let inMemoryKey = typeof process.env[UNSEEN_V3_KEY_ENV] === 'string' ? process.env[UNSEEN_V3_KEY_ENV].trim() : ''; delete process.env[UNSEEN_V3_KEY_ENV];
  const health = await (async () => { if (!inMemoryKey) return { ok: false, errorCode: 'UNSEEN_V3_KEY_MISSING', safeMessage: 'authorized key was not provided via short-lived child environment', networkUsed: false }; const result = await probeDirectOfficial({ apiKey: inMemoryKey, model: 'deepseek-chat', timeoutMs: 15000 }); return { ...result, reportedModelAuthorized: result.ok && DIRECT_OFFICIAL_ALLOWED_MODELS.includes(result.reportedModel) }; })();
  fs.mkdirSync(out, { recursive: true }); const reportPath = path.join(out, 'run-report.json');
  const shell = { schema: 'engram-m4-rule-unseen-v3-run-v1', runnerVersion: UNSEEN_V3_RUNNER_VERSION, mode, label, isRealModelEvidence: false, startedAt: new Date().toISOString(), status: 'blocked-health-check', preregistration: { datasetId: prereg.datasetId, sha256: UNSEEN_V3_PREREG_SHA256, rawShaMatches: true }, transport: { kind: 'direct-official-chat-completions', officialBaseURL: 'https://api.deepseek.com', requestedModel: 'deepseek-chat', dshNativeHostLlmStream: false, networkUsed: health.networkUsed !== false }, implementation: marker.implementation, health, persistencePerformed: false };
  if (!health.ok || !health.reportedModelAuthorized) { const text = safeJson(shell, [], 'blocked'); fs.writeFileSync(reportPath, text, { encoding: 'utf8', flag: 'wx' }); console.log('UNSEEN_V3_BLOCKED ' + JSON.stringify({ status: shell.status, health, reportPath })); process.exitCode = health.errorCode === 'UNSEEN_V3_KEY_MISSING' ? 2 : 3; return; }
  const apiKey = inMemoryKey; inMemoryKey = ''; // retained only in memory; process env entry was already deleted
  if (!apiKey) { fs.writeFileSync(reportPath, safeJson(shell, [], 'blocked'), { encoding: 'utf8', flag: 'wx' }); console.log('UNSEEN_V3_BLOCKED ' + JSON.stringify({ status: 'blocked-health-check', errorCode: 'UNSEEN_V3_KEY_NOT_RETAINED', reportPath })); process.exitCode = 2; return; }
  const adapter = createDirectOfficialHostChat({ apiKey, model: 'deepseek-chat', attemptTimeoutMs: 30000, maxAttempts: 3, totalAttemptBudget: 320 });
  const secrets = [apiKey]; let result = null;
  try { result = await runUnseenV3Suite({ prereg, preregSha256: UNSEEN_V3_PREREG_SHA256, baseHostChat: adapter.hostChat, outputRoot: out, label, mode: 'real', health, implementation: marker.implementation, secrets, adapter }); console.log('UNSEEN_V3_SUMMARY ' + JSON.stringify({ status: result.summary.status, casesCompleted: result.summary.casesCompleted, reportPath, reportSha256: result.summary.reportSha256, budget: result.summary.budget, usage: result.summary.usage, reportedModels: result.summary.reportedModels, scorerOverall: result.summary.scorerOverall, scorerSafety: result.summary.scorerSafety, researchSummary: result.summary.researchSummary })); }
  catch (error) { console.error('UNSEEN_V3_FAILED ' + JSON.stringify({ message: redact(error && error.message, secrets) })); process.exitCode = 1; }
}
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (IS_MAIN) { main().catch((error) => { console.error('UNSEEN_V3_MAIN_FAILED ' + JSON.stringify({ message: String(error && error.message || error).replace(/[\r\n]+/g, ' ').slice(0, 500) })); process.exitCode = 1; }); }
