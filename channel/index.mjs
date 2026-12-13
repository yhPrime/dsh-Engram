// Unified LLM channel: host service first, direct OpenAI-compatible fallback.
import { ChannelUnavailableError, hostChat, probeHost } from './host.mjs';
import { DirectChannelUnavailableError, directChat } from './direct.mjs';
import { createQuota } from './quota.mjs';

export { ChannelUnavailableError, DirectChannelUnavailableError };

export function createLlmChannel(ctx, config) {
  const cfg = config || {};
  const mode = cfg.channel || 'auto';
  const quota = createQuota({ dailyLimit: cfg.dailyLimit || 0 });
  const onUsage = typeof cfg.onUsage === 'function' ? cfg.onUsage : null;
  const directOptions = cfg.direct || {};
  const directReady = Boolean(directOptions.baseURL && directOptions.model);

  async function chat(options) {
    const opts = options || {};
    quota.take();
    let result = null;
    if (mode === 'host' || mode === 'auto') {
      try {
        result = await hostChat(ctx, { ...(cfg.host || {}), ...opts });
      } catch (error) {
        const canFallback = mode === 'auto' && error instanceof ChannelUnavailableError && directReady;
        if (!canFallback) throw error;
      }
    }
    if (!result && directReady) {
      result = await directChat({ ...directOptions, ...opts });
    }
    if (!result) throw new ChannelUnavailableError('no llm channel available: host llm missing and direct is not configured');
    if (onUsage) {
      try {
        onUsage({ ...result, at: new Date().toISOString() });
      } catch (error) {
        // Usage accounting must never break a completed call.
      }
    }
    return result;
  }

  return {
    mode,
    chat,
    probe: () => probeHost(ctx, { ...(cfg.host || {}) }),
    quota: () => quota.snapshot(),
  };
}
