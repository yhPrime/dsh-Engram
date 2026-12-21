// M4 independent rule review provider. A fresh, read-only, request-only host
// LLM call with a fixed system contract; it returns validated review findings
// and metadata only. Persistence, confirmation, activation and pin changes are
// never performed here (rule-service owns those gates).
import { createHash, randomUUID } from 'node:crypto';
import { hostChat as defaultHostChat, normalizeUsage, resolveHostRoute } from '../../channel/host.mjs';
import {
  RULE_REVIEW_PROMPT_VERSION,
  RULE_REVIEW_PROMPT_HASH,
  RULE_REVIEW_SYSTEM_PROMPT,
  RULE_REVIEW_CODES,
  RULE_REVIEW_DEFAULTS,
  RuleReviewError,
  buildReviewUserSnapshot,
  buildReviewUserPrompt,
  parseReviewOutputWithAudit,
  computeBaseRulesHash,
  computeSnapshotHash,
  computeRuleReviewInputHash,
} from './rule-review-schemas.js';

export { RULE_REVIEW_PROMPT_VERSION, RULE_REVIEW_PROMPT_HASH, RULE_REVIEW_SYSTEM_PROMPT, RULE_REVIEW_CODES, RULE_REVIEW_DEFAULTS, RuleReviewError } from './rule-review-schemas.js';
export const RULE_REVIEW_PROVIDER_VERSION = 'm4-rule-review-provider-v1';
export const RULE_REVIEW_OPTION_DEFAULTS = RULE_REVIEW_DEFAULTS;

// Schema-offset repairs are established here, on the raw model output, before
// the result is normalized. Keep the audit bound to this exact trusted result
// object so the rule service records what really happened instead of reparsing
// already-canonical offsets (which would always report zero repairs). A caller
// supplied reviewSchemaAudit property is never sufficient.
const trustedReviewAudits = new WeakMap();
export function getTrustedReviewSchemaAudit(result) {
  if (!result || typeof result !== 'object') return null;
  const audit = trustedReviewAudits.get(result);
  return audit ? cloneJson(audit) : null;
}
function registerTrustedReviewResult(result, audit) {
  trustedReviewAudits.set(result, JSON.parse(JSON.stringify(audit)));
  return result;
}

const RULE_REVIEW_LIMIT_RANGES = Object.freeze({
  maxTokens: [16, 8192],
  timeoutMs: [1, 600000],
  maxInputChars: [512, 200000],
  maxOutputChars: [256, 200000],
  maxRuleChars: [64, 100000],
  maxExistingRules: [0, 500],
  // Mirror the compact contract: callers may tighten limits but cannot
  // re-expand the response shape beyond the reviewed defaults.
  maxAmbiguities: [1, 6],
  maxConflicts: [1, 6],
  maxInterpretations: [2, 4],
  maxOptions: [0, 3],
  maxSummaryChars: [1, 300],
  maxItemChars: [16, 500],
  maxSnippetChars: [1, 300],
  maxOptionLabelChars: [1, 80],
  maxNotesChars: [1, 300],
});
const FACTORY_OPTION_KEYS = Object.freeze(['ctx', 'llm', 'hostChat', 'clock', 'route', 'onMetadata', 'signal', ...Object.keys(RULE_REVIEW_LIMIT_RANGES)]);
const TRUNCATED_FINISH_KINDS = Object.freeze(['length', 'maxtokens', 'maxoutputtokens', 'modellength']);

function plain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function cloneJson(value) { return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value)); }
function fail(code, reason, message, details = {}) { throw new RuleReviewError(code, message, { ...details, reason }); }
function boundedOption(value, name, fallback, min, max) {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
    fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-option', 'options.' + name + ' must be an integer from ' + min + ' to ' + max, { option: name });
  }
  return resolved;
}
function isAbortSignalLike(value) {
  return value !== null && typeof value === 'object' && typeof value.aborted === 'boolean' && typeof value.addEventListener === 'function';
}
function validateTrustedRoute(raw) {
  if (!plain(raw)) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-route', 'trusted rule review route must be a plain {provider, model} object');
  for (const key of Object.keys(raw)) {
    if (key !== 'provider' && key !== 'model') fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-route', 'trusted route accepts only provider and model; credentials/baseURL/system are not accepted');
  }
  if (typeof raw.provider !== 'string' || raw.provider.trim() === '' || raw.provider.length > 256 || typeof raw.model !== 'string' || raw.model.trim() === '' || raw.model.length > 256) {
    fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-route', 'trusted rule review route needs non-empty provider and model strings');
  }
  return Object.freeze({ provider: raw.provider.trim(), model: raw.model.trim() });
}

function truncatedFinishKind(finish) {
  const rawKinds = [];
  if (typeof finish === 'string') rawKinds.push(finish);
  else if (finish !== null && typeof finish === 'object') {
    for (const key of ['kind', 'finishReason', 'finish_reason', 'stopReason', 'stop_reason', 'reason', 'type']) {
      if (typeof finish[key] === 'string') rawKinds.push(finish[key]);
    }
  }
  for (const raw of rawKinds) {
    const normalized = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (TRUNCATED_FINISH_KINDS.includes(normalized)) return normalized;
  }
  return null;
}
function truncationFromHostError(error) {
  if (!error || typeof error !== 'object') return null;
  const fromFinish = truncatedFinishKind(error.finish);
  if (fromFinish) return fromFinish;
  const message = typeof error.message === 'string' ? error.message : '';
  const match = message.match(/finish\s*=\s*([^)\s]+)/i);
  if (match) return truncatedFinishKind(match[1]);
  return null;
}

function nowMs(clock) {
  try {
    const value = clock();
    const numeric = value instanceof Date ? value.getTime() : Number(value);
    return Number.isFinite(numeric) ? numeric : Date.now();
  } catch { return Date.now(); }
}

function fullUsage(rawUsage) {
  const normalized = normalizeUsage(rawUsage);
  return normalized === null ? { inputTokens: null, outputTokens: null, reasoningTokens: null, totalTokens: null } : normalized;
}

async function callHostChatWithAbort({ hostChat, ctx, llm, route, system, user, maxTokens, timeoutMs, externalSignal }) {
  if (externalSignal && externalSignal.aborted) fail(RULE_REVIEW_CODES.ABORTED, 'aborted', 'rule review call was cancelled before it started');
  const controller = new AbortController();
  let abortKind = null;
  let onExternal = null;
  let timer = null;
  const onAbort = () => {
    if (abortKind === 'timeout') fail(RULE_REVIEW_CODES.TIMEOUT, 'timeout', 'rule review timed out after ' + timeoutMs + 'ms', { timeoutMs });
    fail(RULE_REVIEW_CODES.ABORTED, 'aborted', 'rule review call was cancelled');
  };
  const abortPromise = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => {
      try { onAbort(); } catch (error) { reject(error); }
    }, { once: true });
  });
  if (externalSignal) {
    onExternal = () => {
      if (!controller.signal.aborted) {
        abortKind = 'aborted';
        controller.abort(externalSignal.reason);
      }
    };
    externalSignal.addEventListener('abort', onExternal, { once: true });
  }
  timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      abortKind = 'timeout';
      controller.abort(new Error('rule review timeout'));
    }
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  // Request-only: deliberately no sessionId and no tools/skills. Provider and
  // model come only from the trusted host route resolved by this module.
  const chatOptions = { system, user, maxTokens, timeoutMs: 0, signal: controller.signal };
  if (llm !== undefined) chatOptions.llm = llm;
  if (route) { chatOptions.provider = route.provider; chatOptions.model = route.model; }
  const hostPromise = Promise.resolve().then(() => hostChat(ctx, chatOptions));
  hostPromise.catch(() => {});
  try {
    return await Promise.race([hostPromise, abortPromise]);
  } finally {
    clearTimeout(timer);
    if (externalSignal && onExternal) externalSignal.removeEventListener('abort', onExternal);
  }
}

function validateCallOptions(rawOptions) {
  if (rawOptions === undefined) return { signal: undefined, ruleId: null, versionId: null, reviewId: null };
  if (!plain(rawOptions)) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-call-options', 'reviewRule options must be a plain object');
  for (const key of Object.keys(rawOptions)) {
    if (!['signal', 'ruleId', 'versionId', 'reviewId'].includes(key)) {
      fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-call-option', 'reviewRule accepts only signal, ruleId, versionId and the internal reviewId association; provider/model/system/credentials overrides are not accepted', { option: key.length > 64 ? 'invalid' : key });
    }
  }
  if (rawOptions.signal !== undefined && !isAbortSignalLike(rawOptions.signal)) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-option', 'reviewRule options.signal must be an AbortSignal when supplied');
  const normalizeId = (value, name) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.trim() === '' || value.trim().length > 256) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-option', 'reviewRule options.' + name + ' must be a bounded non-empty string or null');
    return value.trim();
  };
  return { signal: rawOptions.signal, ruleId: normalizeId(rawOptions.ruleId, 'ruleId'), versionId: normalizeId(rawOptions.versionId, 'versionId'), reviewId: normalizeId(rawOptions.reviewId, 'reviewId') };
}

export function createRuleReviewProvider(factoryOptions = {}) {
  if (!plain(factoryOptions)) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'createRuleReviewProvider options must be a plain object');
  for (const key of Object.keys(factoryOptions)) {
    if (!FACTORY_OPTION_KEYS.includes(key)) {
      fail(RULE_REVIEW_CODES.INVALID_INPUT, 'unknown-option', 'unknown createRuleReviewProvider option; provider/model/baseURL/credentials/system overrides are not accepted', { option: key.length > 64 ? 'invalid' : key });
    }
  }
  const ctx = factoryOptions.ctx;
  if (ctx === null || typeof ctx !== 'object') fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'createRuleReviewProvider requires the trusted host ctx');
  const hostChat = factoryOptions.hostChat === undefined ? defaultHostChat : factoryOptions.hostChat;
  if (typeof hostChat !== 'function') fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'options.hostChat must be a function when supplied');
  if (factoryOptions.llm !== undefined && (factoryOptions.llm === null || typeof factoryOptions.llm !== 'object')) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'options.llm must be a trusted host llm adapter when supplied');
  const clock = factoryOptions.clock === undefined ? Date.now : factoryOptions.clock;
  if (typeof clock !== 'function') fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'options.clock must be a function when supplied');
  const trustedRoute = factoryOptions.route === undefined || factoryOptions.route === null ? null : validateTrustedRoute(factoryOptions.route);
  if (factoryOptions.onMetadata !== undefined && typeof factoryOptions.onMetadata !== 'function') fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'options.onMetadata must be a function when supplied');
  if (factoryOptions.signal !== undefined && !isAbortSignalLike(factoryOptions.signal)) fail(RULE_REVIEW_CODES.INVALID_INPUT, 'invalid-options', 'options.signal must be an AbortSignal when supplied');
  const limits = {};
  for (const [name, [min, max]] of Object.entries(RULE_REVIEW_LIMIT_RANGES)) {
    limits[name] = boundedOption(factoryOptions[name], name, RULE_REVIEW_DEFAULTS[name], min, max);
  }
  const usesDefaultHostChat = hostChat === defaultHostChat;
  const onMetadata = factoryOptions.onMetadata;
  const defaultSignal = factoryOptions.signal;
  let lastMetadata = null;

  async function recordMetadata(metadata) {
    const stored = typeof structuredClone === 'function' ? structuredClone(metadata) : cloneJson(metadata);
    if (onMetadata) {
      try { await onMetadata(cloneJson(stored)); }
      catch { stored.onMetadataError = true; }
    }
    lastMetadata = stored;
    return stored;
  }

  async function reviewRule(rawInput, rawCallOptions = {}) {
    const startMs = nowMs(clock);
    const startedAt = new Date(startMs).toISOString();
    const invocationId = 'mrr_' + randomUUID();
    let snapshot = null;
    let route = trustedRoute;
    let provider = trustedRoute ? trustedRoute.provider : '';
    let model = trustedRoute ? trustedRoute.model : '';
    let channel = 'host';
    let usage = fullUsage(null);
    let finish = null;
    let reviewedTextHash = null;
    let baseRulesHash = null;
    let inputHash = null;
    let inputChars = 0;
    let reviewedTextLength = 0;
    let ruleId = null;
    let versionId = null;
    let reviewId = null;
    let verdict = null;
    let reviewSchemaAudit = null;
    const baseMeta = (status) => ({
      invocationId,
      version: RULE_REVIEW_PROVIDER_VERSION,
      kind: 'rule-review-call',
      status,
      channel,
      provider,
      model,
      startedAt,
      finishedAt: new Date(nowMs(clock)).toISOString(),
      latencyMs: Math.max(0, nowMs(clock) - startMs),
      usage,
      finish,
      promptVersion: RULE_REVIEW_PROMPT_VERSION,
      promptHash: RULE_REVIEW_PROMPT_HASH,
      reviewedTextHash,
      baseRulesHash,
      inputHash,
      inputChars,
      reviewedTextLength,
      verdict,
      ruleId,
      versionId,
      reviewId,
      usageScope: 'rule_review',
      countsTowardInjectionBudget: false,
      budgetKind: 'provider-llm-usage',
      errorCode: null,
      reviewSchemaAudit,
    });
    try {
      const call = validateCallOptions(rawCallOptions);
      ruleId = call.ruleId;
      versionId = call.versionId;
      reviewId = call.reviewId;
      const externalSignal = call.signal ?? defaultSignal;
      if (externalSignal && externalSignal.aborted) fail(RULE_REVIEW_CODES.ABORTED, 'aborted', 'rule review call was cancelled before it started');
      snapshot = buildReviewUserSnapshot(rawInput, limits);
      const wrappedUser = buildReviewUserPrompt(snapshot);
      inputChars = wrappedUser.length;
      reviewedTextLength = snapshot.rule.reviewedText.length;
      reviewedTextHash = createHash('sha256').update(snapshot.rule.reviewedText, 'utf8').digest('hex');
      baseRulesHash = computeBaseRulesHash(snapshot.existingEffectiveRules, limits);
      inputHash = computeSnapshotHash(snapshot);
      // Independent route selection: only this module resolves the host route;
      // reviewRule input/call options cannot influence provider or model.
      if (!route && usesDefaultHostChat) {
        try { route = validateTrustedRoute(resolveHostRoute(ctx, {})); }
        catch (error) {
          fail(RULE_REVIEW_CODES.ROUTE_UNAVAILABLE, 'host-route-unavailable', 'rule review route unavailable: no trusted host model selection', { cause: error });
        }
      }
      if (route) { provider = route.provider; model = route.model; }
      let result;
      try {
        result = await callHostChatWithAbort({
          hostChat, ctx, llm: factoryOptions.llm, route,
          system: RULE_REVIEW_SYSTEM_PROMPT, user: wrappedUser,
          maxTokens: limits.maxTokens, timeoutMs: limits.timeoutMs, externalSignal,
        });
      } catch (error) {
        if (error instanceof RuleReviewError) throw error;
        if (error && error.code === 'LLM_CHANNEL_UNAVAILABLE') {
          fail(RULE_REVIEW_CODES.ROUTE_UNAVAILABLE, 'host-route-unavailable', 'rule review route unavailable during host call', { cause: error });
        }
        const truncatedViaError = truncationFromHostError(error);
        if (truncatedViaError) {
          fail(RULE_REVIEW_CODES.TRUNCATED, 'output-truncated', 'rule review model output was truncated by the token limit (finish kind "' + truncatedViaError + '", maxTokens=' + limits.maxTokens + '); refusing to accept partial findings', { finishKind: truncatedViaError, maxTokens: limits.maxTokens });
        }
        fail(RULE_REVIEW_CODES.PROVIDER_ERROR, 'host-chat-error', 'host LLM call failed for rule review', { cause: error });
      }
      if (!plain(result)) fail(RULE_REVIEW_CODES.PROVIDER_ERROR, 'invalid-host-result', 'host LLM adapter returned an invalid result object');
      if (result.ok === false) fail(RULE_REVIEW_CODES.PROVIDER_ERROR, 'host-chat-not-ok', 'host LLM call did not succeed for rule review');
      channel = typeof result.channel === 'string' && result.channel.trim() ? result.channel : 'host';
      if (typeof result.provider === 'string' && result.provider.trim()) provider = result.provider;
      if (typeof result.model === 'string' && result.model.trim()) model = result.model;
      usage = fullUsage(result.usage);
      finish = result.finish ?? null;
      const truncatedKind = truncatedFinishKind(finish);
      if (truncatedKind !== null) {
        fail(RULE_REVIEW_CODES.TRUNCATED, 'output-truncated', 'rule review model output was truncated by the token limit (finish kind "' + truncatedKind + '", maxTokens=' + limits.maxTokens + '); refusing to parse or accept partial findings', { finishKind: truncatedKind, maxTokens: limits.maxTokens, outputChars: typeof result.text === 'string' ? result.text.length : 0 });
      }
      if (typeof result.text !== 'string') fail(RULE_REVIEW_CODES.EMPTY, 'no-text-result', 'host LLM returned no text result for rule review');
      const text = result.text.trim();
      if (text === '') fail(RULE_REVIEW_CODES.EMPTY, 'empty-model-output', 'host LLM returned an empty rule review result');
      if (text.length > limits.maxOutputChars) fail(RULE_REVIEW_CODES.SCHEMA, 'output-too-large', 'rule review model output exceeds maxOutputChars', { length: text.length, maxOutputChars: limits.maxOutputChars });
      const checkedOutcome = parseReviewOutputWithAudit(text, { snapshot, limits });
      const checked = checkedOutcome.result;
      reviewSchemaAudit = checkedOutcome.audit;
      verdict = checked.verdict;
      const response = {
        ok: true,
        ...checked,
        reviewedTextHash,
        baseRulesHash,
        inputHash,
        ruleId,
        versionId,
        promptVersion: RULE_REVIEW_PROMPT_VERSION,
        promptHash: RULE_REVIEW_PROMPT_HASH,
        channel,
        provider,
        model,
        usage,
        finish,
        startedAt,
        finishedAt: new Date(nowMs(clock)).toISOString(),
        latencyMs: Math.max(0, nowMs(clock) - startMs),
        invocationId,
        status: 'ok',
        errorCode: null,
        reviewSchemaAudit,
        countsTowardInjectionBudget: false,
        budgetKind: 'provider-llm-usage',
        usageScope: 'rule_review',
      };
      await recordMetadata(baseMeta('ok'));
      return registerTrustedReviewResult(cloneJson(response), checkedOutcome.audit);
    } catch (error) {
      const typed = error instanceof RuleReviewError ? error : new RuleReviewError(RULE_REVIEW_CODES.PROVIDER_ERROR, 'rule review provider internal error', { reason: 'internal-provider-error', cause: error });
      const stored = await recordMetadata({ ...baseMeta('error'), errorCode: typed.code, errorReason: typed.details.reason ?? typed.code });
      typed.metadata = cloneJson(stored);
      throw typed;
    }
  }
  reviewRule.getLastRunMetadata = () => (lastMetadata === null ? null : cloneJson(lastMetadata));
  return reviewRule;
}

export { computeBaseRulesHash, computeRuleReviewInputHash, computeSnapshotHash } from './rule-review-schemas.js';
export default createRuleReviewProvider;
