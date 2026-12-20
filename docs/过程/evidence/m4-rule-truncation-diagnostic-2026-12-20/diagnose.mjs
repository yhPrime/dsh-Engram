// Bounded real-model diagnostic for rule review output truncation. No retries.
// Reads the API key only inside this short-lived process; never prints or persists it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
const repoRoot = process.cwd();
const probeDir = 'D:/DSH-data/tmp/lead-m4-truncation-probe';
const keyPath = path.join(repoRoot, 'key.txt');
let apiKey = fs.readFileSync(keyPath, 'utf8').replace(/^\uFEFF/, '').trim();
if (!apiKey) throw new Error('missing API key');
process.env.ENGRAM_GOLD_API_KEY = apiKey;
const { createRuleReviewProvider, RULE_REVIEW_SYSTEM_PROMPT, RULE_REVIEW_PROMPT_HASH, RULE_REVIEW_DEFAULTS } = await import(pathToFileURL(path.join(repoRoot, 'kernel/rules/rule-review-provider.js')).href);
const { buildReviewUserSnapshot, buildReviewUserPrompt } = await import(pathToFileURL(path.join(repoRoot, 'kernel/rules/rule-review-schemas.js')).href);
const sha = s => crypto.createHash('sha256').update(s,'utf8').digest('hex');
const normalize = s => typeof s === 'string' ? s.replace(/\r\n/g,'\n').trim() : '';
const CASES = {
 A: '从下一条回复开始，适用于此后所有回复（包括简短确认和澄清提问）：每条回复开头必须先用一句话给出结论或当前判断；如果信息不足，开头就明确写出目前无法确定以及需要确认的事项。随后只列出支撑该结论所需的最小必要步骤，省略背景和可选建议。',
 B: '只对需要分析、判断或给出建议的回复适用，简短确认、询问澄清和纯事实回答不必套用：先直接写出结论或明确写“目前无法确定”，再简要说明理由。'
};
const ORIGINALS = {
 A: '以后每次回答都先给出结论，再补充必要步骤。',
 B: '所有回答都必须先给出结论，再说明理由。'
};
const mode = process.argv[2] || 'baseline';
const caseId = process.argv[3] || 'A';
if (!['A','B'].includes(caseId)) throw new Error('bad case id');
const ledgerPath = path.join(probeDir, 'http-ledger.json');
const ledger = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath,'utf8')) : { attempts: [] };
if (ledger.attempts.length >= 6) throw new Error('diagnostic HTTP attempt budget exhausted (6)');
if (!['baseline','native-shape'].includes(mode)) throw new Error('experimental variants not yet implemented');
const nativeShape = mode === 'native-shape';
const finalText = CASES[caseId];
// Fresh revision review: originalText and confirmedText both describe the confirmed final wording; no existing rules in this minimal probe.
const input = { rule: { originalText: nativeShape ? ORIGINALS[caseId] : finalText, confirmedText: finalText, scope: { kind: 'user' }, kind: 'rule' }, existingEffectiveRules: [], locale: 'zh-CN' };
const snapshot = buildReviewUserSnapshot(input);
const user = buildReviewUserPrompt(snapshot);
const captures = [];
const safe = s => { let v = String(s ?? ''); if (apiKey) v = v.split(apiKey).join('[REDACTED]'); return v.replace(/[\r\n]+/g,' ').slice(0,700); };
async function hostChat(ctx, options) {
  const started = Date.now(); const startedAt = new Date(started).toISOString();
  const body = { model: 'deepseek-chat', messages: [{ role: 'system', content: options.system }, { role: 'user', content: options.user }], stream: false, max_tokens: options.maxTokens, temperature: 0 };
  const capture = { mode, caseId, requestedModel: body.model, endpoint: 'https://api.deepseek.com/chat/completions', startedAt, systemSha256: sha(options.system), userSha256: sha(options.user), maxTokens: options.maxTokens };
  try {
    const response = await fetch('https://api.deepseek.com/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + apiKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
    const raw = await response.text();
    capture.httpStatus = response.status; capture.elapsedMs = Date.now() - started;
    let data = null; try { data = JSON.parse(raw); } catch { capture.nonJsonEnvelope = true; }
    capture.responseId = data && data.id || null; capture.reportedModel = data && data.model || null; capture.created = data && data.created || null; capture.usage = data && data.usage || null;
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : '';
    capture.finishReason = choice ? choice.finish_reason : null;
    capture.output = text; capture.outputChars = text.length; capture.outputSha256 = sha(text);
    capture.reasoningChars = choice && choice.message && typeof choice.message.reasoning_content === 'string' ? choice.message.reasoning_content.length : 0;
    const trimmed = text.trim();
    capture.jsonParseable = false; capture.jsonInfo = null;
    try { const parsed = JSON.parse(trimmed); capture.jsonParseable = true; capture.jsonInfo = { keys: Object.keys(parsed), verdict: parsed.verdict ?? null, ambiguities: Array.isArray(parsed.ambiguities) ? parsed.ambiguities.length : null, conflicts: Array.isArray(parsed.conflicts) ? parsed.conflicts.length : null, summaryChars: typeof parsed.summary === 'string' ? parsed.summary.length : null, notesChars: typeof parsed.notes === 'string' ? parsed.notes.length : null }; } catch (e) { capture.jsonError = safe(e.message); }
    captures.push(capture);
    if (!response.ok) { const err = new Error('official API HTTP ' + response.status + ': ' + safe(data && data.error && data.error.message || raw)); err.code = 'M4_DIAG_HTTP_' + response.status; err.safeDetail = safe(data && data.error && data.error.message || raw); throw err; }
    if (!choice) { const err = new Error('official API response had no choice'); err.code = 'M4_DIAG_NO_CHOICE'; throw err; }
    const kindMap = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', content_filter: 'content_filter', insufficient_system_resource: 'insufficient_system_resource' };
    return { ok: true, channel: 'direct-official-diagnostic', provider: 'direct-official', model: capture.reportedModel || body.model, text, usage: data.usage || null, finish: { kind: kindMap[choice.finish_reason] || choice.finish_reason || null }, latencyMs: capture.elapsedMs };
  } catch (error) {
    if (!captures.length) { capture.elapsedMs = Date.now() - started; capture.transportError = safe(error && error.message || error); captures.push(capture); }
    const err = new Error('diagnostic transport/provider failure: ' + safe(error && error.message || error)); err.code = error && error.code || 'M4_DIAG_TRANSPORT'; throw err;
  }
}
const provider = createRuleReviewProvider({ ctx: { diagnostic: true }, hostChat, clock: Date.now, timeoutMs: 190000 });
let providerOutcome = null;
try {
  const result = await provider(input, { reviewId: 'diag-' + mode + '-' + caseId });
  providerOutcome = { ok: true, verdict: result.verdict, summaryChars: result.summary.length, ambiguities: result.ambiguities.length, conflicts: result.conflicts.length, notesChars: result.notes ? result.notes.length : 0, model: result.model, channel: result.channel, usage: result.usage, finish: result.finish, latencyMs: result.latencyMs, promptVersion: result.promptVersion, promptHash: result.promptHash, serializedCanonicalChars: JSON.stringify({ version: result.version, verdict: result.verdict, summary: result.summary, ambiguities: result.ambiguities, conflicts: result.conflicts, ...(result.notes ? {notes: result.notes} : {}) }).length };
} catch (error) {
  providerOutcome = { ok: false, name: error && error.name || null, code: error && error.code || null, reason: error && error.details && error.details.reason || null, message: safe(error && error.message || error), detailsFinishKind: error && error.details && error.details.finishKind || null, detailsMaxTokens: error && error.details && error.details.maxTokens || null, detailsOutputChars: (error && error.details && error.details.outputChars !== undefined ? error.details.outputChars : null), metadataStatus: error && error.metadata && error.metadata.status || null, metadataFinish: error && error.metadata && error.metadata.finish || null, metadataUsage: error && error.metadata && error.metadata.usage || null, metadataErrorCode: error && error.metadata && error.metadata.errorCode || null };
}
const record = { schema: 'lead-m4-truncation-probe-call-v1', mode, caseId, completedAt: new Date().toISOString(), requestedModel: 'deepseek-chat', transport: 'official direct-official Chat Completions (not DSH-native host route)', defaultMaxTokens: RULE_REVIEW_DEFAULTS.maxTokens, promptHash: RULE_REVIEW_PROMPT_HASH, systemChars: RULE_REVIEW_SYSTEM_PROMPT.length, snapshot, userChars: user.length, user, providerOutcome, capture: captures[0] || null };
const serialized = JSON.stringify(record, null, 2);
// Hard guard: no API key material may reach disk or stdout.
function assertNoSecret(value) { if (typeof value === 'string' && value.includes(apiKey)) throw new Error('secret guard rejected output'); }
assertNoSecret(serialized);
const outPath = path.join(probeDir, mode + '-' + caseId + '.json');
fs.writeFileSync(outPath, serialized + '\n', { flag: 'wx' });
ledger.attempts.push({ at: record.completedAt, mode, caseId, httpStatus: (captures[0] && captures[0].httpStatus !== undefined ? captures[0].httpStatus : null), finishReason: (captures[0] && captures[0].finishReason !== undefined ? captures[0].finishReason : null), elapsedMs: (captures[0] && captures[0].elapsedMs !== undefined ? captures[0].elapsedMs : null), http: 1, file: outPath, providerCode: providerOutcome.code || null, outputChars: (captures[0] && captures[0].outputChars !== undefined ? captures[0].outputChars : null), usage: (captures[0] && captures[0].usage || null) });
const ledgerText = JSON.stringify(ledger, null, 2); assertNoSecret(ledgerText); fs.writeFileSync(ledgerPath, ledgerText + '\n');
delete process.env.ENGRAM_GOLD_API_KEY; apiKey = '';
const c = captures[0] || {}; const p = { ...providerOutcome };
process.stdout.write(JSON.stringify({ file: outPath, mode, caseId, httpStatus: c.httpStatus, finishReason: c.finishReason, reportedModel: c.reportedModel, elapsedMs: c.elapsedMs, outputChars: c.outputChars, jsonParseable: c.jsonParseable, jsonInfo: c.jsonInfo, usage: c.usage, providerOutcome: p, attemptsTotal: ledger.attempts.length }, null, 2) + '\n');