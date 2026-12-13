// Host LLM channel: uses the DSH host llm service from a plugin context.
// Contract verified against dsh-prime-memory 0.31.5 dist/llm.js:574-627 (2026-12-11).
export const HOST_CHANNEL = 'host';
const HOST_MODULE = '@deepseek-ai/dsh-llm';
let createUserMessagePromise;

export class ChannelUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChannelUnavailableError';
    this.code = 'LLM_CHANNEL_UNAVAILABLE';
  }
}

export function getHostLlm(ctx) {
  try {
    const llm = ctx && typeof ctx.get === 'function' ? ctx.get('llm') : null;
    return llm && typeof llm.stream === 'function' ? llm : null;
  } catch (error) {
    return null;
  }
}

export function resolveHostRoute(ctx, config) {
  const cfg = config || {};
  if (cfg.provider && cfg.model) return { provider: cfg.provider, model: cfg.model };
  let selection = null;
  try {
    const defaults = ctx && typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : null;
    selection = defaults && typeof defaults.currentSelection === 'function' ? defaults.currentSelection() : null;
  } catch (error) {
    selection = null;
  }
  const provider = cfg.provider || (selection && selection.provider);
  const model = cfg.model || (selection && selection.model);
  if (provider && model) return { provider, model };
  throw new ChannelUnavailableError('no model route: configure llm.provider/llm.model or a host default model');
}

export function providerOmitsTemperature(provider) {
  return provider === 'openai-codex';
}

async function createUserMessage(content) {
  if (createUserMessagePromise === undefined) {
    createUserMessagePromise = import(HOST_MODULE)
      .then((mod) => (typeof mod.createUserMessage === 'function' ? mod.createUserMessage : null))
      .catch(() => null);
  }
  const create = await createUserMessagePromise;
  if (typeof create === 'function') {
    try {
      return create({ content, source: { kind: 'user' } });
    } catch (error) {
      // fall through to the documented plain message shape
    }
  }
  return { role: 'user', content, source: { kind: 'user' } };
}

function anySignal(signals) {
  const list = signals.filter(Boolean);
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    inputTokens: usage.inputTokens ?? usage.promptTokens ?? usage.prompt_tokens ?? null,
    outputTokens: usage.outputTokens ?? usage.completionTokens ?? usage.completion_tokens ?? null,
    reasoningTokens: usage.reasoningTokens ?? null,
    totalTokens: usage.totalTokens ?? usage.total_tokens ?? null,
  };
}

export async function hostChat(ctx, options) {
  const opts = options || {};
  // Batch callers can capture the service once and keep using it after the host
  // turn disposes its context; otherwise every call re-resolves ctx.get('llm').
  const llm = opts.llm || getHostLlm(ctx);
  if (!llm) throw new ChannelUnavailableError('host llm service is not registered (ctx.get("llm"))');
  const route = resolveHostRoute(ctx, opts);
  const timeoutMs = opts.timeoutMs === undefined ? 60000 : opts.timeoutMs;
  const signals = [];
  if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs));
  if (opts.signal) signals.push(opts.signal);
  const startedAt = Date.now();
  const request = {
    provider: route.provider,
    model: route.model,
    messages: [await createUserMessage([{ type: 'text', text: String(opts.user ?? '') }])],
    maxTokens: opts.maxTokens === undefined ? 512 : opts.maxTokens,
    signal: anySignal(signals),
  };
  if (opts.system) request.system = String(opts.system);
  if (opts.temperature !== undefined && opts.temperature !== null && !providerOmitsTemperature(route.provider)) {
    request.temperature = opts.temperature;
  }
  if (opts.reasoningEffort) request.reasoningEffort = opts.reasoningEffort;
  if (opts.sessionId) request.sessionId = opts.sessionId;

  let deltaText = '';
  let blockText = '';
  let usage = null;
  let finish = null;
  for await (const chunk of llm.stream(request)) {
    if (!chunk || typeof chunk !== 'object') continue;
    if (chunk.type === 'text-delta' && chunk.text) deltaText += chunk.text;
    else if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && chunk.block.text) blockText = chunk.block.text;
    else if (chunk.type === 'usage') usage = chunk.usage ?? chunk;
    else if (chunk.type === 'finish') finish = chunk.reason ?? chunk;
  }
  if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
    const detail = finish.failure && finish.failure.message ? ': ' + finish.failure.message : '';
    throw new Error('host llm ' + finish.kind + detail);
  }
  const text = (blockText || deltaText).trim();
  if (text === '' && finish && finish.kind && finish.kind !== 'stop') {
    throw new Error('host llm returned empty text (finish=' + finish.kind + ')');
  }
  return {
    ok: true,
    channel: HOST_CHANNEL,
    provider: route.provider,
    model: route.model,
    text,
    usage: normalizeUsage(usage),
    finish,
    latencyMs: Date.now() - startedAt,
  };
}

function summarizeList(list, keys) {
  if (!Array.isArray(list)) return null;
  const ids = list
    .map((item) => {
      if (typeof item === 'string') return item;
      for (const key of keys) if (item && item[key]) return String(item[key]);
      return null;
    })
    .filter(Boolean)
    .slice(0, 10);
  return { count: list.length, ids };
}

export async function probeHost(ctx, options) {
  const opts = options || {};
  const llm = getHostLlm(ctx);
  if (!llm) {
    return {
      available: false,
      channel: HOST_CHANNEL,
      ok: false,
      reason: 'host llm service is not registered (ctx.get("llm"))',
    };
  }
  const report = { available: true, channel: HOST_CHANNEL };
  try {
    const providers = typeof llm.listProviders === 'function' ? await llm.listProviders() : null;
    report.providers = summarizeList(providers, ['provider', 'id', 'name']);
  } catch (error) {
    report.providersError = error.message;
  }
  let route;
  try {
    route = resolveHostRoute(ctx, opts);
  } catch (error) {
    return { ...report, routable: false, ok: false, reason: error.message };
  }
  report.routable = true;
  report.provider = route.provider;
  report.model = route.model;
  try {
    const models = typeof llm.listModels === 'function' ? await llm.listModels(route.provider) : null;
    report.models = summarizeList(models, ['model', 'id', 'name']);
  } catch (error) {
    report.modelsError = error.message;
  }
  const startedAt = Date.now();
  try {
    const result = await hostChat(ctx, {
      ...opts,
      provider: route.provider,
      model: route.model,
      system: 'You are a connectivity probe. Reply with exactly one word: pong',
      user: opts.prompt || 'ping',
      maxTokens: 16,
      temperature: 0,
    });
    return {
      ...report,
      ok: true,
      text: result.text,
      latencyMs: result.latencyMs,
      usage: result.usage,
      finish: result.finish,
    };
  } catch (error) {
    return { ...report, ok: false, reason: error.message, latencyMs: Date.now() - startedAt };
  }
}
