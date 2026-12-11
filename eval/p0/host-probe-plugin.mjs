// Temporary host-only probe: load with --patch into a headless profile, then it exits after one call.
import { writeFileSync } from 'node:fs';
import { hostChat } from '../../channel/host.mjs';

export const name = 'gam-host-probe';
export const inject = ['llm', 'agentDefaultModel'];

export function apply(ctx) {
  const out = process.env.GAM_PROBE_OUT || 'gam-host-probe-result.json';
  const delayMs = Number(process.env.GAM_PROBE_DELAY_MS || 3000);
  setTimeout(async () => {
    const startedAt = Date.now();
    try {
      const res = await hostChat(ctx, {
        user: process.env.GAM_PROBE_PROMPT || '只回复 OK 两个字母，不要解释',
        maxTokens: 32,
        timeoutMs: 60000,
      });
      writeFileSync(out, JSON.stringify({ ok: true, wallMs: Date.now() - startedAt, result: res }, null, 2));
    } catch (error) {
      writeFileSync(out, JSON.stringify({ ok: false, wallMs: Date.now() - startedAt, name: error && error.name, code: error && error.code, message: error && error.message }, null, 2));
    }
    process.exit(0);
  }, delayMs);
}
