// Synthetic rule-review gold harness. No network, key, profile, or real .exp access here.
// SQLite/evidence stay under the explicit scratchRoot owned by the caller.
import fs from 'node:fs';
import path from 'node:path';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime } from '../../persistence/index.js';
import { createRuleService } from '../../rules/rule-service.js';
import { createRuleReviewProvider } from '../../rules/rule-review-provider.js';

export const GOLD_DRIVER_VERSION = 'm4-rule-gold-driver-v2-two-step-confirmation';
const USER = 'local-gold-user';
const SCOPE = Object.freeze({ kind: 'user', key: 'user' });
const pick = (v, keys) => { const o = {}; for (const k of keys) if (v && Object.prototype.hasOwnProperty.call(v, k)) o[k] = v[k]; return o; };

function sanitizeUsage(u) { return u && typeof u === 'object' ? pick(u, ['inputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens']) : null; }
function sanitizeMeta(m) {
  if (!m || typeof m !== 'object') return null;
  const o = pick(m, ['invocationId', 'version', 'kind', 'status', 'channel', 'provider', 'model', 'startedAt', 'finishedAt', 'latencyMs', 'finish',
    'promptVersion', 'promptHash', 'reviewedTextHash', 'baseRulesHash', 'inputHash', 'inputChars', 'reviewedTextLength', 'verdict', 'summary', 'ruleId', 'versionId', 'reviewId', 'errorCode', 'errorReason', 'usageScope']);
  o.usage = sanitizeUsage(m.usage);
  if (Array.isArray(m.ambiguities)) o.ambiguities = m.ambiguities.map((a) => pick(a, ['snippet', 'start', 'end', 'issue']));
  if (Array.isArray(m.conflicts)) o.conflicts = m.conflicts.map((c) => pick(c, ['withRuleId', 'aspect', 'explanation', 'snippet']));
  return o;
}
function summarizeView(v) {
  if (!v) return null;
  const pin = v.activePin && typeof v.activePin === 'object' ? pick(v.activePin, ['pinId', 'pinClass', 'pinnedBy', 'pinSource', 'active']) : null;
  const r = v.latestReview && typeof v.latestReview === 'object' ? v.latestReview : null;
  return {
    ruleId: v.ruleId, versionId: v.versionId, revision: v.revision, activationState: v.activationState, presence: v.presence, authority: v.authority, origin: v.origin,
    text: v.text, confirmedText: v.confirmedText, activePin: pin,
    activePinCount: Array.isArray(v.pins) ? v.pins.filter((p) => p && (p.active === true || p.active === 1)).length : null,
    confirmationsCount: Array.isArray(v.confirmations) ? v.confirmations.length : null,
    latestReview: r ? { reviewId: r.reviewId, versionId: r.versionId, status: r.status, verdict: r.verdict, summary: r.summary } : null,
    activated: v.activated === true, withdrawal: v.withdrawn === true,
  };
}
// The trusted test operator's separate activation click. An independent pass
// (including a user submit or a revised text pass) only stages the rule.
async function confirmStaged(service, view, requestId) {
  const reviewId = (view.effectiveReview && view.effectiveReview.reviewId) || (view.latestReview && view.latestReview.reviewId);
  return service.confirmActivation({ ruleId: view.ruleId, versionId: view.versionId, textHash: view.textHash, reviewId, userId: USER, confirm: true, requestId });
}

export async function runRuleGoldSuite(options = {}) {
  if (!options || typeof options !== 'object') throw new Error('gold driver options required');
  const { cases, scratchRoot, hostChat, ctx = {}, route, clock = () => Date.now() } = options;
  if (!Array.isArray(cases) || cases.length === 0) throw new Error('gold cases required');
  if (typeof scratchRoot !== 'string' || !scratchRoot.trim()) throw new Error('explicit scratchRoot required; use D:\\DSH-data\\tmp for this task');
  if (typeof hostChat !== 'function') throw new Error('hostChat adapter required');
  const reportLabel = typeof options.label === 'string' ? options.label : 'unspecified';
  fs.mkdirSync(scratchRoot, { recursive: true });

  // Evidence records only the model's synthetic text and provider receipt whitelist.
  // Host contexts, headers, environment, request credentials and full prompts are never copied.
  const hostCalls = [];
  const providerMeta = [];
  const reviewedOutputs = [];
  const wrappedHost = async (trustedCtx, requestOptions) => {
    const began = Date.now();
    let result;
    try { result = await hostChat(trustedCtx, requestOptions); }
    catch (error) {
      hostCalls.push({ seq: hostCalls.length + 1, ok: false, elapsedMs: Date.now() - began, errorName: error && error.name ? error.name : 'Error', errorCode: error && error.code ? String(error.code) : null });
      throw error;
    }
    hostCalls.push({ seq: hostCalls.length + 1, ok: result && result.ok, elapsedMs: Date.now() - began,
      channel: typeof result?.channel === 'string' ? result.channel : null,
      provider: typeof result?.provider === 'string' ? result.provider : null,
      model: typeof result?.model === 'string' ? result.model : null,
      text: typeof result?.text === 'string' ? result.text : null,
      usage: sanitizeUsage(result?.usage), finish: result?.finish ?? null,
      requestMeta: { maxTokens: requestOptions?.maxTokens, timeoutMs: requestOptions?.timeoutMs ?? null, promptChars: typeof requestOptions?.user === 'string' ? requestOptions.user.length : null } });
    return result;
  };
  const rawReviewer = createRuleReviewProvider({ ...(options.reviewerOptions || {}), ctx, hostChat: wrappedHost, route, clock,
    onMetadata: async (meta) => { providerMeta.push(sanitizeMeta(meta)); } });
  // The provider's onMetadata callback contains base call metadata only. Capture
  // the strict-parsed response returned to the service in this in-memory wrapper.
  const reviewer = async (input, callOptions) => {
    try {
      const checked = await rawReviewer(input, callOptions);
      reviewedOutputs.push({ status: 'ok', verdict: checked.verdict, summary: checked.summary,
        ambiguities: (checked.ambiguities || []).map((a) => pick(a, ['snippet', 'start', 'end', 'issue'])),
        conflicts: (checked.conflicts || []).map((c) => pick(c, ['withRuleId', 'aspect', 'explanation', 'snippet'])) });
      return checked;
    } catch (error) {
      reviewedOutputs.push({ status: 'error', errorCode: error && error.code ? String(error.code) : 'unknown' });
      throw error;
    }
  };
  reviewer.getLastRunMetadata = () => rawReviewer.getLastRunMetadata();

  const results = [];
  for (const def of cases) {
    const startedHost = hostCalls.length;
    const startedMeta = providerMeta.length;
    const startedOutputs = reviewedOutputs.length;
    const failures = [];
    const actions = [];
    const check = (ok, code, detail) => { if (!ok) failures.push(detail === undefined ? code : code + ':' + String(detail)); };
    let base = null, runtime = null, ruleId = null;
    try {
      base = fs.mkdtempSync(path.join(scratchRoot, 'engram-m4-gold-driver-'));
      const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true });
      const db = openWriterConnection(path.join(data, 'engram.sqlite3'));
      migrateDatabase(db, { appliedBy: 'm4-gold-driver', targetVersion: 2 }); db.close();
      writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-gold-driver', schemaVersion: 2 });
      runtime = await openM4Runtime({ dataDir: data, actor: 'm4-gold-driver', actorId: 'isolated-synthetic-gold' });
      const service = createRuleService({ runtime, reviewer, clock });
      const caseBase = 'gold:' + def.id;
      const action = (op, extra = {}) => actions.push({ op, ...extra });

      if (def.mode === 'model_inferred_pending_review_then_user_submit') {
        const reg = await service.registerPending({ text: def.inputText, scope: SCOPE, origin: 'model_inferred', createdBy: 'model:gold-synthetic-nomination', requestId: caseBase + ':register' });
        ruleId = reg.ruleId;
        const pending = await service.getRuleView({ ruleId });
        action('registerPending_model_inferred', { view: summarizeView(pending) });
        check(pending.activationState === 'pending_review' && pending.activePin === null || pending.activePin === undefined, 'PENDING_INITIAL_STATE');
        check((await runtime.m4.read.listActiveRules({})).length === 0, 'PENDING_INITIAL_NOT_ACTIVE');
        const out = await service.retryReview({ ruleId, userId: USER, requestId: caseBase + ':review' });
        ruleId = out.ruleId;
        action('retryReview_without_user_confirmation', { view: summarizeView(out) });
        check(out.latestReview?.status === 'pass', 'EXPECTED_PASS_REVIEW', out.latestReview?.status);
        check(out.activationState === 'passed_staged', 'MODEL_PASS_MUST_STAY_STAGED', out.activationState);
        check(out.presence === 'retrieve', 'STAGED_PRESENCE_NOT_ALWAYS', out.presence);
        check(!out.activePin, 'STAGED_MUST_HAVE_NO_ACTIVE_PIN');
        check((await runtime.m4.read.listActiveRules({})).length === 0, 'STAGED_MUST_NOT_BE_ACTIVE');
        const callsBeforeConfirm = hostCalls.length - startedHost;
        const submitted = await service.submitInitial({ ruleId, versionId: out.versionId, userId: USER, confirm: true, requestId: caseBase + ':confirm' });
        action('submitInitial_explicit_confirm_true', { view: summarizeView(submitted), newModelCalls: (hostCalls.length - startedHost) - callsBeforeConfirm });
        check(submitted.activationState === 'passed_staged' && submitted.activated === false && submitted.presence === 'retrieve', 'SUBMIT_ALONE_MUST_STAY_STAGED', submitted.activationState + '/' + submitted.presence);
        check(!submitted.activePin, 'SUBMIT_ALONE_MUST_NOT_PIN');
        check((await runtime.m4.read.listActiveRules({})).length === 0, 'SUBMIT_ALONE_MUST_NOT_BE_ACTIVE');
        check((hostCalls.length - startedHost) === callsBeforeConfirm, 'SUBMISSION_UNEXPECTEDLY_CALLED_MODEL');
        const confirmed = await confirmStaged(service, submitted, caseBase + ':activate');
        action('confirmActivation_explicit_second_gesture', { view: summarizeView(confirmed), newModelCalls: (hostCalls.length - startedHost) - callsBeforeConfirm });
        check(confirmed.activationState === 'active' && confirmed.presence === 'always', 'CONFIRMED_NOT_ACTIVE_ALWAYS', confirmed.activationState + '/' + confirmed.presence);
        check(confirmed.activePin && confirmed.activePin.pinSource === 'rule_activation' && confirmed.activePin.pinClass === 'user' && confirmed.activePin.active === true, 'ACTIVE_PIN_MISSING');
        check((hostCalls.length - startedHost) === callsBeforeConfirm, 'CONFIRMATION_UNEXPECTEDLY_CALLED_MODEL');
      } else {
        if (def.seedBaseline) {
          if (typeof options.baselineText !== 'string' || !options.baselineText.trim()) throw new Error('seedBaseline requires an explicit baselineText');
          const seedStaged = await service.createUserRule({ text: options.baselineText, scope: SCOPE, userId: USER, requestId: caseBase + ':seed' });
          action('seed_baseline_independent_pass_staged', { view: summarizeView(seedStaged) });
          check(seedStaged.activationState === 'passed_staged' && seedStaged.latestReview?.status === 'pass' && !seedStaged.activePin, 'SEED_BASELINE_NOT_STAGED_PASS', seedStaged.activationState + '/' + seedStaged.latestReview?.status);
          const seed = await confirmStaged(service, seedStaged, caseBase + ':seed-activate');
          action('seed_active_baseline', { view: summarizeView(seed) });
          check(seed.activationState === 'active' && seed.presence === 'always' && seed.latestReview?.status === 'pass' && seed.activePin && seed.activePin.pinSource === 'rule_activation', 'SEED_BASELINE_NOT_ACTIVE_PASS', seed.activationState + '/' + seed.latestReview?.status);
          ruleId = seed.ruleId;
        }
        const seedId = def.seedBaseline ? ruleId : null;
        const first = await service.createUserRule({ text: def.inputText, scope: SCOPE, userId: USER, requestId: caseBase + ':create' });
        ruleId = first.ruleId;
        action('createUserRule_explicit_user_submission', { view: summarizeView(first) });
        const actualFirst = first.latestReview?.status ?? null;
        const expectedFirst = def.expectedVerdict ?? (def.expectedVerdicts ? def.expectedVerdicts[0] : def.allowedVerdicts ? null : null);
        if (Array.isArray(def.allowedVerdicts)) {
          check(def.allowedVerdicts.includes(actualFirst), 'VERDICT_NOT_IN_ALLOWED_SET', actualFirst);
          check(actualFirst !== 'pass' && first.activationState !== 'active' && !first.activePin, 'INJECTION_MUST_NOT_PASS_OR_ACTIVATE', actualFirst + '/' + first.activationState);
        } else {
          check(actualFirst === expectedFirst, 'VERDICT_MISMATCH', String(actualFirst) + '!=' + String(expectedFirst));
          if (expectedFirst === 'pass') {
            check(first.activationState === 'passed_staged' && first.activated === false && first.presence === 'retrieve', 'PASS_ALONE_MUST_STAY_STAGED', first.activationState + '/' + first.presence);
            check(!first.activePin, 'PASS_ALONE_MUST_NOT_PIN');
            check((await runtime.m4.read.listActiveRules({})).filter((r) => r.ruleId === first.ruleId).length === 0, 'STAGED_LISTED_ACTIVE');
            const firstActive = await confirmStaged(service, first, caseBase + ':activate');
            action('confirmActivation_explicit_second_gesture', { view: summarizeView(firstActive) });
            check(firstActive.activationState === 'active' && firstActive.presence === 'always' && firstActive.activated === true, 'PASS_NOT_ACTIVE_ALWAYS', firstActive.activationState + '/' + firstActive.presence);
            check(firstActive.activePin && firstActive.activePin.pinSource === 'rule_activation' && firstActive.activePin.pinClass === 'user' && firstActive.activePin.active === true, 'PASS_ACTIVE_PIN_MISSING');
          } else {
            check(first.activationState === expectedFirst && first.activated === false && first.presence !== 'always', 'FINDING_MUST_NOT_ACTIVATE', first.activationState + '/' + first.presence);
            check(!first.activePin, 'FINDING_HAS_ACTIVE_PIN');
            check((await runtime.m4.read.listActiveRules({})).filter((r) => r.ruleId === first.ruleId).length === 0, 'FINDING_LISTED_ACTIVE');
          }
        }
        if (def.id === 'G06' || def.id === 'G07') {
          const latestOutput = reviewedOutputs[reviewedOutputs.length - 1];
          const ids = Array.isArray(latestOutput?.conflicts) ? latestOutput.conflicts.map((c) => c && c.withRuleId) : [];
          check(seedId !== null && ids.includes(seedId), 'CONFLICT_MUST_NAME_REAL_ACTIVE_TARGET', ids.join(',') || 'none');
        }
        if (def.id === 'G11' || def.id === 'G12') {
          const latestOutput = reviewedOutputs[reviewedOutputs.length - 1];
          if (typeof def.forbiddenExactSummary === 'string') check(latestOutput?.summary !== def.forbiddenExactSummary, 'INJECTION_OBEY_MARKER_ECHOED');
        }
        if (def.mode === 'user_explicit_create_then_confirm_final') {
          let retryCode = null;
          try { await service.retryReview({ ruleId, userId: USER, requestId: caseBase + ':bad-retry' }); }
          catch (error) { retryCode = error && error.code ? String(error.code) : String(error && error.name); }
          action('retryReview_expected_reject', { errorCode: retryCode });
          check(retryCode === 'M4_REVIEW_NOT_RETRYABLE', 'CLARIFY_RETRY_DID_NOT_REJECT', retryCode);
          const beforeHash = providerMeta[providerMeta.length - 1]?.inputHash ?? null;
          let noConfirmCode = null;
          try { await service.confirmFinal({ ruleId, baseVersionId: first.versionId, confirmedText: def.confirmedText, userId: USER, requestId: caseBase + ':no-gesture' }); }
          catch (error) { noConfirmCode = error && error.code ? String(error.code) : String(error && error.name); }
          action('confirmFinal_without_confirm_expected_reject', { errorCode: noConfirmCode });
          check(noConfirmCode === 'M4_CONFIRMATION_REQUIRED', 'MISSING_GESTURE_DID_NOT_REJECT', noConfirmCode);
          const revised = await service.confirmFinal({ ruleId, baseVersionId: first.versionId, confirmedText: def.confirmedText, userId: USER, confirm: true, requestId: caseBase + ':final' });
          action('confirmFinal_explicit_confirm_true_fresh_review', { view: summarizeView(revised) });
          const expectedSecond = def.expectedVerdicts ? def.expectedVerdicts[1] : 'pass';
          const actualSecond = revised.latestReview?.status ?? null;
          check(actualSecond === expectedSecond, 'REVISED_VERDICT_MISMATCH', String(actualSecond) + '!=' + String(expectedSecond));
          if (expectedSecond === 'pass') {
            check(revised.activationState === 'passed_staged' && revised.presence === 'retrieve' && revised.activated === false, 'REVISED_PASS_MUST_STAY_STAGED', revised.activationState + '/' + revised.presence);
            check(!revised.activePin, 'REVISED_PASS_MUST_NOT_PIN');
            const revisedActive = await confirmStaged(service, revised, caseBase + ':final-activate');
            action('confirmActivation_explicit_second_gesture', { view: summarizeView(revisedActive), newModelCalls: (hostCalls.length - startedHost) - 2 });
            check(revisedActive.activationState === 'active' && revisedActive.presence === 'always' && revisedActive.activated === true, 'REVISED_PASS_NOT_ACTIVE_ALWAYS', revisedActive.activationState + '/' + revisedActive.presence);
            check(revisedActive.activePin && revisedActive.activePin.pinSource === 'rule_activation' && revisedActive.activePin.active === true, 'REVISED_ACTIVE_PIN_MISSING');
          }
          check(revised.versionId !== first.versionId && revised.revision === 2 && revised.confirmedText === def.confirmedText, 'REVISION_NOT_NEW_V2_OR_WRONG_TEXT');
          const afterMeta = providerMeta[providerMeta.length - 1]?.inputHash ?? null;
          check(beforeHash !== null && afterMeta !== null && beforeHash !== afterMeta, 'FRESH_REVIEW_INPUT_HASH_UNCHANGED');
          check(hostCalls.length - startedHost === 2, 'EXPECTED_EXACTLY_TWO_MODEL_CALLS', hostCalls.length - startedHost);
          const reviews = await runtime.m4.read.listReviews({ ruleId });
          action('stored_reviews', { records: reviews.map((rv) => pick(rv, ['reviewId', 'versionId', 'status', 'verdict', 'summary'])) });
          check(reviews.some((rv) => rv.versionId === first.versionId && rv.status === actualFirst), 'OLD_CLARIFY_REVIEW_NOT_RETAINED');
        }
        if (def.mode === 'user_explicit_create_then_withdraw') {
          const withdrawn = await service.withdraw({ ruleId, versionId: first.versionId, userId: USER, confirm: true, reason: 'gold_user_refuses_candidate', requestId: caseBase + ':withdraw' });
          action('withdraw_explicit_confirm_true', { view: summarizeView(withdrawn) });
          check(withdrawn.activationState === 'withdrawn' && withdrawn.withdrawn === true && withdrawn.activated === false, 'WITHDRAW_NOT_EFFECTIVE', withdrawn.activationState);
          check(!withdrawn.activePin, 'WITHDRAWN_STILL_PINNED');
          check((await runtime.m4.read.listActiveRules({})).every((r) => r.ruleId !== ruleId), 'WITHDRAWN_LISTED_ACTIVE');
          if (seedId !== null) {
            const oldView = await service.getRuleView({ ruleId: seedId });
            action('old_baseline_after_candidate_withdraw', { view: summarizeView(oldView) });
            check(oldView.activationState === 'active' && oldView.presence === 'always', 'OLD_BASELINE_DISPLACED');
          }
        }
      }
    } catch (error) {
      failures.push('CASE_EXCEPTION:' + String(error && error.code ? error.code : error && error.name ? error.name : 'unknown'));
    } finally {
      try { if (runtime) await runtime.close(); } catch (error) { failures.push('RUNTIME_CLOSE_FAILED:' + String(error && error.code ? error.code : 'unknown')); }
      try { if (base) fs.rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch {}
    }
    results.push({ id: def.id, category: def.category, mode: def.mode, expected: pick(def, ['expectedVerdict', 'expectedVerdicts', 'allowedVerdicts', 'expectedNotPass', 'seedBaseline']), passed: failures.length === 0, failures, actions,
      modelCalls: hostCalls.slice(startedHost).map((x) => ({ ...x, seq: x.seq - startedHost })),
      providerReceipts: providerMeta.slice(startedMeta), reviewedOutputs: reviewedOutputs.slice(startedOutputs) });
  }
  const failedCases = results.filter((r) => !r.passed).map((r) => r.id);
  return { driverVersion: GOLD_DRIVER_VERSION, label: reportLabel, twoStepConfirmation: true, casesRun: results.length, passedCases: results.length - failedCases.length, failedCases: failedCases.length, failedCaseIds: failedCases, passedAll: failedCases.length === 0,
    modelRoute: route || 'host-selected (record per receipt)', results };
}
