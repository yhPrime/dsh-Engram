// Direct LLM channel: OpenAI-compatible chat/completions over HTTP.
// Used only when the host llm service is unavailable or when channel === 'direct'.
import { normalizeUsage } from './host.mjs';

export const DIRECT_CHANNEL = 'direct';

export class DirectChannelUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DirectChannelUnavailableError';
    this.code = 'LLM_DIRECT_UNAVAILABLE';
  }
}

function endpoint(baseURL) {
  const base = String(baseURL).replace(/\/+$/, '');
  return base.endsWith('/chat/completions') ? base : base + '/chat/completions';
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        return part && typeof part.text === 'string' ? part.text : '';
      })
      .join('');
  }
  return '';
}

export async function directChat(options) {
  const opts = options || {};
  if (!opts.baseURL) throw new DirectChannelUnavailableError('direct channel requires baseURL');
  if (!opts.model) throw new DirectChannelUnavailableError('direct channel requires model');
  const messages = [];
  if (opts.system) messages.push({ role: 'system', content: String(opts.system) });
  messages.push({ role: 'user', content: String(opts.user ?? '') });
  const body = { model: opts.model, messages, stream: false };
  if (opts.temperature !== undefined && opts.temperature !== null) body.temperature = opts.temperature;
  if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
  const headers = { 'content-type': 'application/json' };
  if (opts.apiKey) headers.authorization = 'Bearer ' + opts.apiKey;

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs === undefined ? 60000 : opts.timeoutMs;
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null;
  const startedAt = Date.now();
  let response;
  try {
    response = await (opts.fetchImpl || fetch)(endpoint(opts.baseURL), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) throw new Error('direct llm timeout after ' + timeoutMs + 'ms');
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }

  const payloadText = await response.text();
  if (!response.ok) throw new Error('direct llm HTTP ' + response.status + ': ' + payloadText.slice(0, 300));
  let payload;
  try {
    payload = JSON.parse(payloadText);
  } catch (error) {
    throw new Error('direct llm returned non-JSON body');
  }
  const message = payload && payload.choices && payload.choices[0] && payload.choices[0].message;
  return {
    ok: true,
    channel: DIRECT_CHANNEL,
    provider: 'direct',
    model: opts.model,
    text: contentText(message && message.content).trim(),
    usage: normalizeUsage(payload && payload.usage),
    finish: { kind: 'stop' },
    latencyMs: Date.now() - startedAt,
  };
}
