import fs from 'node:fs';
import { createDirectOfficialHostChat, DIRECT_OFFICIAL_VERSION } from './direct-official-adapter.mjs';
const apiKey = process.env.DSH_GOLD_API_KEY || '';
if (!apiKey) { console.log(JSON.stringify({ok:false,error:'missing-child-env-key'})); process.exit(2); }
const model = process.env.DSH_GOLD_MODEL || 'deepseek-chat';
const adapter = createDirectOfficialHostChat({ apiKey, model, attemptTimeoutMs: 20000, maxAttempts: 2 });
const began = new Date().toISOString(); const t0 = Date.now();
let result; let error = null;
try { result = await adapter.hostChat({}, { system: 'You are a connectivity probe. Reply with exactly one word: pong', user: 'ping', maxTokens: 8, temperature: 0, provider: 'direct-official' }); await new Promise(r => setTimeout(r, 150)); }
catch (e) { const msg = e && e.message ? String(e.message).split(apiKey).join('[REDACTED]') : 'unknown'; error = { name: e?.name || 'Error', code: e?.code || null, message: msg }; }
const report = { schema: 'engram-m4-direct-official-health-v1', adapterVersion: DIRECT_OFFICIAL_VERSION, transport: adapter.transport, nativeHostLlmStream: false, model, endpoint: adapter.baseURL, began, elapsedMs: Date.now() - t0, attemptTimeoutMs: adapter.attemptTimeoutMs, maxAttempts: adapter.maxAttempts, ok: !!result?.ok && !error, result: result ? { ok: result.ok, channel: result.channel, provider: result.provider, model: result.model, text: result.text, usage: result.usage, finish: result.finish, latencyMs: result.latencyMs } : null, error, httpAttempts: adapter.getAudit() };
fs.writeFileSync(new URL('./health.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
if (!report.ok) process.exit(3);