// Temporary model transport for isolated rule-gold run. Not a DSH-native llm.stream route.
// Key comes only from the child process environment; never logged, persisted, or returned.
export const DIRECT_OFFICIAL_VERSION = 'direct-official-chat-v1';
const OFFICIAL_BASE = 'https://api.deepseek.com';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function positiveInt(value, fallback, max) { const n = Number(value); return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : fallback; }
function safeError(error, secret) { let message = error && error.message ? String(error.message) : String(error); if (secret) message = message.split(secret).join('[REDACTED]'); return message.replace(/[\r\n]+/g, ' ').slice(0, 500); }
function fail(code, message) { const e = new Error(message); e.name = 'DirectOfficialError'; e.code = code; return e; }
function normalizeUsage(raw) { if (!raw || typeof raw !== 'object') return null; return { inputTokens: raw.prompt_tokens ?? null, outputTokens: raw.completion_tokens ?? null, reasoningTokens: raw.completion_tokens_details?.reasoning_tokens ?? null, totalTokens: raw.total_tokens ?? null }; }
export function createDirectOfficialHostChat(config = {}) {
  const secret = typeof config.apiKey === 'string' ? config.apiKey : '';
  const model = typeof config.model === 'string' && config.model ? config.model : 'deepseek-chat';
  const baseURL = (typeof config.baseURL === 'string' && config.baseURL ? config.baseURL : OFFICIAL_BASE).replace(/\/+$/, '');
  const attemptTimeoutMs = positiveInt(config.attemptTimeoutMs, 30000, 120000);
  const maxAttempts = positiveInt(config.maxAttempts, 2, 3);
  const audit = []; let sequence = 0;
  async function hostChat(_ctx, rawOptions = {}) {
    if (!secret) throw fail('DIRECT_OFFICIAL_KEY_MISSING', 'official API key is absent from child environment');
    if (baseURL !== OFFICIAL_BASE) throw fail('DIRECT_OFFICIAL_ENDPOINT_REJECTED', 'only official https://api.deepseek.com endpoint is permitted');
    if (typeof rawOptions.user !== 'string' || !rawOptions.user) throw fail('DIRECT_OFFICIAL_BAD_REQUEST', 'missing user prompt');
    const messages = [];
    if (typeof rawOptions.system === 'string' && rawOptions.system) messages.push({ role: 'system', content: rawOptions.system });
    messages.push({ role: 'user', content: rawOptions.user });
    if (rawOptions.provider && rawOptions.provider !== 'direct-official') throw fail('DIRECT_OFFICIAL_ROUTE_MISMATCH', 'unexpected provider on direct adapter');
    const body = { model, messages, stream: false, max_tokens: positiveInt(rawOptions.maxTokens, 1024, 8192), temperature: 0 };
    const logicalSeq = ++sequence; const logicalStart = Date.now(); let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (rawOptions.signal && rawOptions.signal.aborted) throw fail('DIRECT_OFFICIAL_ABORTED', 'caller aborted before request');
      const began = Date.now(); const timeout = new AbortController(); const timer = setTimeout(() => timeout.abort(), attemptTimeoutMs); if (typeof timer.unref === 'function') timer.unref();
      const signal = rawOptions.signal ? AbortSignal.any([rawOptions.signal, timeout.signal]) : timeout.signal; let response = null; let data = null; let timedOut = false; let networkFailure = null;
      try { response = await fetch(baseURL + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret }, body: JSON.stringify(body), signal }); const rawText = await response.text(); try { data = JSON.parse(rawText); } catch { data = null; } }
      catch (error) { if (timeout.signal.aborted) timedOut = true; else if (rawOptions.signal && rawOptions.signal.aborted) { clearTimeout(timer); throw fail('DIRECT_OFFICIAL_ABORTED', 'caller aborted request'); } else networkFailure = error; } finally { clearTimeout(timer); }
      const elapsedMs = Date.now() - began;
      if (response && response.ok) {
        const choice = Array.isArray(data?.choices) ? data.choices[0] : null; const text = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : ''; const usage = normalizeUsage(data?.usage); const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
        if (!text) { audit.push({ logicalSeq, attempt, at: new Date(began).toISOString(), model, httpStatus: response.status, elapsedMs, outcome: 'empty_response', finishReason, usage }); throw fail('DIRECT_OFFICIAL_EMPTY_RESPONSE', 'official API returned no assistant text (finish=' + String(finishReason) + ')'); }
        const finish = { kind: finishReason === 'stop' ? 'stop' : finishReason === 'length' ? 'length' : 'other', reason: finishReason };
        audit.push({ logicalSeq, attempt, at: new Date(began).toISOString(), model, httpStatus: response.status, elapsedMs, outcome: 'success', finishReason, usage });
        return { ok: true, channel: 'direct-official', provider: 'direct-official', model: typeof data.model === 'string' && data.model ? data.model : model, text, usage, finish, latencyMs: Date.now() - logicalStart };
      }
      const status = response ? response.status : null; let detail = ''; if (data?.error) detail = typeof data.error === 'string' ? data.error : [data.error.code, data.error.type, data.error.message].filter(Boolean).join(': ');
      detail = safeError(detail || (networkFailure ? networkFailure : timedOut ? 'attempt timeout after ' + attemptTimeoutMs + 'ms' : 'HTTP ' + status), secret);
      const retryable = status === null || status === 408 || status === 409 || status === 429 || status >= 500; const code = timedOut ? 'DIRECT_OFFICIAL_TIMEOUT' : networkFailure ? 'DIRECT_OFFICIAL_NETWORK' : 'DIRECT_OFFICIAL_HTTP_' + status;
      const retryAfterRaw = response?.headers?.get('retry-after'); const retryAfter = retryAfterRaw && Number.isFinite(Number(retryAfterRaw)) ? Math.min(5000, Math.max(0, Number(retryAfterRaw) * 1000)) : null; const willRetry = retryable && attempt < maxAttempts; const retryDelayMs = willRetry ? Math.max(retryAfter ?? 0, 500 * (2 ** (attempt - 1))) : null;
      audit.push({ logicalSeq, attempt, at: new Date(began).toISOString(), model, httpStatus: status, elapsedMs, outcome: timedOut ? 'timeout' : networkFailure ? 'network_error' : 'http_error', code, detail, retryable, willRetry, retryDelayMs });
      lastError = fail(code, 'official API request failed: ' + detail); if (!willRetry) throw lastError; await sleep(retryDelayMs);
    }
    throw lastError || fail('DIRECT_OFFICIAL_FAILED', 'official API request failed');
  }
  return { hostChat, model, baseURL, transport: 'direct-official-chat-completions', nativeHostLlmStream: false, attemptTimeoutMs, maxAttempts, getAudit: () => structuredClone(audit), auditCount: () => audit.length };
}
