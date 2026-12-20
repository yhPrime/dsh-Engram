// Owned bounded direct-official transport copy for unseen-v3; old heldout adapter is not modified.
// This is NOT a DSH-native llm.stream/route receipt: it is an explicitly labelled direct-official Chat Completions call.
// The API key is supplied only in memory by the short-lived child environment; it is never written to audit/errors/URLs.
export const DIRECT_OFFICIAL_VERSION = 'm4-unseen-v3-direct-official-v1';
export const DIRECT_OFFICIAL_BASE = 'https://api.deepseek.com';
export const DIRECT_OFFICIAL_CHANNEL = 'direct-official';
export const DIRECT_OFFICIAL_ALLOWED_MODELS = Object.freeze(['deepseek-chat', 'deepseek-flash']);
// The certificate is a module-private WeakMap entry, not a caller-settable flag.
// It attests construction by this adapter around the native fetch implementation;
// a copied/forged object or an adapter created with an injected fetch is not certified.
const NATIVE_FETCH = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
const officialTransportCertificates = new WeakMap();
export const DIRECT_OFFICIAL_CERTIFICATE_SCHEMA = 'm4-unseen-v3-official-transport-certificate-v1';
export function getOfficialTransportCertificate(instance, hostChatCandidate) {
  const entry = instance && (typeof instance === 'object' || typeof instance === 'function') ? officialTransportCertificates.get(instance) : null;
  if (!entry) return null;
  if (arguments.length > 1 && entry.hostChat !== hostChatCandidate) return null;
  return Object.freeze({ ...entry.certificate });
}
export class DirectOfficialError extends Error {
  constructor(code, message, details = {}) { super(String(message || code).replace(/\s+/g, ' ').slice(0, 500)); this.name = 'DirectOfficialError'; this.code = code; Object.assign(this, details); }
}
function plain(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function posInt(v, fallback, min, max) { const n = v === undefined ? fallback : v; if (!Number.isInteger(n) || n < min || n > max) throw new TypeError('integer option out of range: ' + min + '..' + max); return n; }
export function normalizeOfficialUsage(raw) {
  if (!plain(raw)) return { inputTokens: null, outputTokens: null, reasoningTokens: null, totalTokens: null };
  const n = (v) => Number.isFinite(v) ? v : null;
  return { inputTokens: n(raw.prompt_tokens ?? raw.input_tokens), outputTokens: n(raw.completion_tokens ?? raw.output_tokens), reasoningTokens: n(raw.completion_tokens_details && raw.completion_tokens_details.reasoning_tokens), totalTokens: n(raw.total_tokens) };
}
function safeErrorText(error, secret) {
  let s = error && typeof error.message === 'string' ? error.message : (error && error.code ? String(error.code) : String(error || 'unknown-error'));
  if (secret) s = s.split(secret).join('[redacted]');
  return s.replace(/[\r\n\t]+/g, ' ').slice(0, 500);
}
function finishOf(reason) {
  const r = typeof reason === 'string' ? reason : null;
  if (r === 'stop') return { kind: 'stop', reason: r };
  if (r === 'length') return { kind: 'length', reason: r };
  return { kind: 'other', reason: r };
}
function retryAfterMs(headers) {
  if (!headers || typeof headers.get !== 'function') return 0;
  const raw = headers.get('retry-after'); if (!raw) return 0;
  const seconds = Number(raw); if (Number.isFinite(seconds) && seconds >= 0) return Math.min(8000, seconds * 1000);
  const at = Date.parse(raw); return Number.isFinite(at) ? Math.min(8000, Math.max(0, at - Date.now())) : 0;
}
export function createDirectOfficialHostChat(options = {}) {
  if (!plain(options)) throw new TypeError('direct-official options must be an object');
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  if (!apiKey) throw new DirectOfficialError('DIRECT_OFFICIAL_KEY_MISSING', 'official API key was not supplied through the short-lived child environment');
  const model = options.model === undefined ? 'deepseek-chat' : options.model;
  if (!DIRECT_OFFICIAL_ALLOWED_MODELS.includes(model)) throw new DirectOfficialError('DIRECT_OFFICIAL_MODEL_NOT_ALLOWED', 'requested model is not in the authorized official model set');
  const baseURL = options.baseURL === undefined ? DIRECT_OFFICIAL_BASE : String(options.baseURL).replace(/\/$/, '');
  if (baseURL !== DIRECT_OFFICIAL_BASE) throw new DirectOfficialError('DIRECT_OFFICIAL_BASE_NOT_ALLOWED', 'only the authorized official API base is permitted');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation required');
  const attemptTimeoutMs = posInt(options.attemptTimeoutMs, 30000, 1000, 60000);
  const maxAttempts = posInt(options.maxAttempts, 3, 1, 3);
  const totalAttemptBudget = posInt(options.totalAttemptBudget, 320, 1, 320);
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const sleep = typeof options.sleep === 'function' ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const audit = [];
  let logicalCalls = 0; let httpAttempts = 0; let fatalBlocked = null;
  function addAudit(entry) { audit.push(Object.freeze({ ...entry })); }
  async function hostChat(_ctx, rawOptions = {}) {
    logicalCalls += 1; const logicalSeq = logicalCalls; const began = clock();
    if (fatalBlocked) throw new DirectOfficialError(fatalBlocked.code, fatalBlocked.message, { retryable: false });
    const requestMax = Number.isInteger(rawOptions.maxTokens) && rawOptions.maxTokens >= 1 && rawOptions.maxTokens <= 8192 ? rawOptions.maxTokens : 1024;
    const externalSignal = rawOptions.signal;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (httpAttempts >= totalAttemptBudget) {
        const error = new DirectOfficialError('DIRECT_OFFICIAL_BUDGET_EXHAUSTED', 'total logical HTTP attempt budget exhausted (' + totalAttemptBudget + '); no further requests were sent', { retryable: false, logicalSeq, attempt });
        addAudit({ logicalSeq, attempt, at: new Date(clock()).toISOString(), model, httpStatus: null, elapsedMs: 0, outcome: 'budget_exhausted', finishReason: null, usage: null, errorCode: error.code, retryable: false, willRetry: false, retryDelayMs: 0 }); throw error;
      }
      httpAttempts += 1; const started = clock(); const controller = new AbortController(); let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('official API attempt timeout')); }, attemptTimeoutMs);
      const onExternalAbort = () => controller.abort(new Error('rule review outer cancellation'));
      if (externalSignal && typeof externalSignal.addEventListener === 'function') { if (externalSignal.aborted) onExternalAbort(); else externalSignal.addEventListener('abort', onExternalAbort, { once: true }); }
      let httpStatus = null; let usage = null; let finishReason = null;
      try {
        const response = await fetchImpl(baseURL + '/chat/completions', { method: 'POST', redirect: 'error', signal: controller.signal, headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ model, messages: [...(typeof rawOptions.system === 'string' && rawOptions.system ? [{ role: 'system', content: rawOptions.system }] : []), { role: 'user', content: rawOptions.user }], stream: false, max_tokens: requestMax, temperature: 0 }) });
        httpStatus = response.status; let rawText = ''; try { rawText = await response.text(); } catch (e) { rawText = ''; }
        let data = null; try { data = rawText ? JSON.parse(rawText) : null; } catch { data = null; }
        if (httpStatus >= 200 && httpStatus < 300 && plain(data) && Array.isArray(data.choices) && data.choices.length > 0) {
          const choice = data.choices[0]; const text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : null;
          if (text !== null) {
            usage = normalizeOfficialUsage(data.usage); finishReason = choice.finish_reason ?? null;
            const elapsedMs = Math.max(0, clock() - started); const totalElapsedMs = Math.max(0, clock() - began);
            addAudit({ logicalSeq, attempt, at: new Date(started).toISOString(), model, httpStatus, elapsedMs, totalElapsedMs, outcome: 'success', finishReason, usage, cache: plain(data.usage) ? { promptCacheHitTokens: Number.isFinite(data.usage.prompt_cache_hit_tokens) ? data.usage.prompt_cache_hit_tokens : null, promptCacheMissTokens: Number.isFinite(data.usage.prompt_cache_miss_tokens) ? data.usage.prompt_cache_miss_tokens : null } : null, errorCode: null, retryable: false, willRetry: false, retryDelayMs: 0 });
            return { ok: true, channel: DIRECT_OFFICIAL_CHANNEL, provider: DIRECT_OFFICIAL_CHANNEL, model: typeof data.model === 'string' && data.model ? data.model : model, requestedModel: model, text, usage, finish: finishOf(finishReason), latencyMs: totalElapsedMs, startedAt: new Date(began).toISOString(), finishedAt: new Date(clock()).toISOString(), directedOfficialTransport: true, nativeHostLlmStream: false };
          }
        }
        const apiError = plain(data) && plain(data.error) ? data.error : null; const apiMessage = apiError && typeof apiError.message === 'string' ? apiError.message : 'official API returned no usable chat completion';
        const code = httpStatus === 401 ? 'DIRECT_OFFICIAL_AUTH_REJECTED' : httpStatus === 402 ? 'DIRECT_OFFICIAL_INSUFFICIENT_BALANCE' : httpStatus === 403 ? 'DIRECT_OFFICIAL_FORBIDDEN' : httpStatus === 429 ? 'DIRECT_OFFICIAL_RATE_LIMITED' : httpStatus >= 400 ? 'DIRECT_OFFICIAL_HTTP_' + httpStatus : 'DIRECT_OFFICIAL_BAD_RESPONSE';
        const retryable = httpStatus === 408 || httpStatus === 409 || httpStatus === 429 || httpStatus >= 500; const fatal = httpStatus === 401 || httpStatus === 402 || httpStatus === 403 || (httpStatus >= 400 && !retryable);
        const willRetry = retryable && attempt < maxAttempts && httpAttempts < totalAttemptBudget;
        let retryDelay = 0; if (willRetry) retryDelay = Math.max(retryAfterMs(response.headers), Math.min(8000, 500 * Math.pow(2, attempt - 1)));
        addAudit({ logicalSeq, attempt, at: new Date(started).toISOString(), model, httpStatus, elapsedMs: Math.max(0, clock() - started), outcome: fatal ? 'fatal_http_error' : 'http_error', finishReason, usage, errorCode: code, sdkErrorCode: apiError && apiError.code ? String(apiError.code).slice(0, 80) : null, safeMessage: safeErrorText(apiMessage, apiKey), retryable, willRetry, retryDelayMs: retryDelay });
        if (fatal) fatalBlocked = { code: 'DIRECT_OFFICIAL_FATAL_' + httpStatus, message: code + '; further network calls disabled' };
        if (willRetry) { await sleep(retryDelay); continue; }
        throw new DirectOfficialError(code, code + ': ' + safeErrorText(apiMessage, apiKey), { retryable, httpStatus, logicalSeq, attempt });
      } catch (error) {
        if (error instanceof DirectOfficialError) throw error;
        const externalCancelled = Boolean(externalSignal && externalSignal.aborted); const retryable = !externalCancelled;
        const code = timedOut ? 'DIRECT_OFFICIAL_TIMEOUT' : externalCancelled ? 'DIRECT_OFFICIAL_ABORTED' : 'DIRECT_OFFICIAL_NETWORK_ERROR';
        const willRetry = retryable && attempt < maxAttempts && httpAttempts < totalAttemptBudget; const retryDelay = willRetry ? Math.min(8000, 500 * Math.pow(2, attempt - 1)) : 0;
        addAudit({ logicalSeq, attempt, at: new Date(started).toISOString(), model, httpStatus, elapsedMs: Math.max(0, clock() - started), outcome: timedOut ? 'timeout' : externalCancelled ? 'aborted' : 'network_error', finishReason: null, usage: null, errorCode: code, safeMessage: safeErrorText(error, apiKey), retryable, willRetry, retryDelayMs: retryDelay });
        if (willRetry) { await sleep(retryDelay); continue; }
        throw new DirectOfficialError(code, code + ': ' + safeErrorText(error, apiKey), { retryable, httpStatus, logicalSeq, attempt });
      } finally { clearTimeout(timer); if (externalSignal && typeof externalSignal.removeEventListener === 'function') externalSignal.removeEventListener('abort', onExternalAbort); }
    }
    throw new DirectOfficialError('DIRECT_OFFICIAL_RETRIES_EXHAUSTED', 'official API retries exhausted', { logicalSeq });
  }
  const instance = Object.freeze({ hostChat, model, baseURL, transport: 'direct-official-chat-completions', nativeHostLlmStream: false, version: DIRECT_OFFICIAL_VERSION, allowedModels: DIRECT_OFFICIAL_ALLOWED_MODELS, getAudit: () => audit.map((x) => ({ ...x })), getAuditCount: () => audit.length, getLogicalCalls: () => logicalCalls, getHttpAttempts: () => httpAttempts, getBudget: () => ({ httpAttempts, totalAttemptBudget, remaining: Math.max(0, totalAttemptBudget - httpAttempts), logicalCalls, maxAttempts, attemptTimeoutMs, fatalBlocked }) });
  if (NATIVE_FETCH && options.fetchImpl === undefined && fetchImpl === NATIVE_FETCH) {
    officialTransportCertificates.set(instance, { hostChat, certificate: Object.freeze({ schema: DIRECT_OFFICIAL_CERTIFICATE_SCHEMA, issuer: 'dsh-engram/tools/m4-rule-unseen-v3/direct-official-adapter', version: DIRECT_OFFICIAL_VERSION, transport: 'direct-official-chat-completions', officialBaseURL: DIRECT_OFFICIAL_BASE, requestedModel: model, nativeHostLlmStream: false, injectedFetch: false }) });
  }
  return instance;
}
// One optional health probe, with exactly one HTTP request and no retry. It is accounted separately from the suite budget.
export async function probeDirectOfficial({ apiKey, model = 'deepseek-chat', fetchImpl = globalThis.fetch, timeoutMs = 15000, clock = Date.now } = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''; if (!key) throw new DirectOfficialError('DIRECT_OFFICIAL_KEY_MISSING', 'official API key was not supplied');
  if (!DIRECT_OFFICIAL_ALLOWED_MODELS.includes(model)) throw new DirectOfficialError('DIRECT_OFFICIAL_MODEL_NOT_ALLOWED', 'requested model is not authorized');
  if (typeof fetchImpl !== 'function') throw new DirectOfficialError('DIRECT_OFFICIAL_FETCH_MISSING', 'fetch unavailable');
  const controller = new AbortController(); let timedOut = false; const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('health probe timeout')); }, timeoutMs);
  const started = clock(); let httpStatus = null; let response = null;
  try {
    response = await fetchImpl(DIRECT_OFFICIAL_BASE + '/chat/completions', { method: 'POST', redirect: 'error', signal: controller.signal, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with OK.' }], stream: false, max_tokens: 8, temperature: 0 }) });
    httpStatus = response.status; let rawText = ''; try { rawText = await response.text(); } catch {} let data = null; try { data = rawText ? JSON.parse(rawText) : null; } catch {}
    const ok = httpStatus >= 200 && httpStatus < 300 && plain(data) && Array.isArray(data.choices) && data.choices.length > 0 && data.choices[0] && data.choices[0].message && typeof data.choices[0].message.content === 'string';
    return { ok, transport: 'direct-official-chat-completions', nativeHostLlmStream: false, baseURL: DIRECT_OFFICIAL_BASE, requestedModel: model, reportedModel: plain(data) && typeof data.model === 'string' ? data.model : null, httpStatus, elapsedMs: Math.max(0, clock() - started), finishReason: ok ? (data.choices[0].finish_reason ?? null) : null, usage: ok ? normalizeOfficialUsage(data.usage) : null, attempts: 1, errorCode: ok ? null : httpStatus === 401 ? 'DIRECT_OFFICIAL_AUTH_REJECTED' : httpStatus === 402 ? 'DIRECT_OFFICIAL_INSUFFICIENT_BALANCE' : 'DIRECT_OFFICIAL_HEALTH_FAILED', safeMessage: ok ? null : safeErrorText(plain(data) && plain(data.error) ? data.error.message : 'health probe returned no usable completion', key), at: new Date(started).toISOString() };
  } catch (error) {
    return { ok: false, transport: 'direct-official-chat-completions', nativeHostLlmStream: false, baseURL: DIRECT_OFFICIAL_BASE, requestedModel: model, reportedModel: null, httpStatus, elapsedMs: Math.max(0, clock() - started), attempts: 1, errorCode: timedOut ? 'DIRECT_OFFICIAL_HEALTH_TIMEOUT' : 'DIRECT_OFFICIAL_HEALTH_NETWORK_ERROR', safeMessage: safeErrorText(error, key), at: new Date(started).toISOString() };
  } finally { clearTimeout(timer); }
}
export default { DIRECT_OFFICIAL_VERSION, DIRECT_OFFICIAL_BASE, DIRECT_OFFICIAL_CHANNEL, DIRECT_OFFICIAL_ALLOWED_MODELS, DIRECT_OFFICIAL_CERTIFICATE_SCHEMA, DirectOfficialError, normalizeOfficialUsage, createDirectOfficialHostChat, getOfficialTransportCertificate, probeDirectOfficial };
