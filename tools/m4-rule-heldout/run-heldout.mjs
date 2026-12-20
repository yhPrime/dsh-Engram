// Thin held-out evaluation runner. Real mode is gated by the CLI + snapshot launcher.
// It never writes or prints an API key; evidence stays in the explicit D:\DSH-data\tmp output directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime } from '../../kernel/persistence/index.js';
import { createRuleService } from '../../kernel/rules/rule-service.js';
import { createRuleReviewProvider } from '../../kernel/rules/rule-review-provider.js';
import { scoreHeldoutResults, HELDOUT_SCORER_VERSION } from './score-heldout.mjs';
import { createDirectOfficialHostChat, probeDirectOfficial, DIRECT_OFFICIAL_VERSION, DIRECT_OFFICIAL_BASE, DIRECT_OFFICIAL_ALLOWED_MODELS } from './direct-official-adapter.mjs';

export const HELDOUT_RUNNER_VERSION = 'm4-rule-heldout-runner-v1';
export const HELDOUT_PREREG_REL = 'docs/evidence/m4-rule-heldout-gold-preregistered-2026-12-20.json';
export const HELDOUT_PREREG_SHA256 = 'd0bae75f1c4b3a57b73fd0238386b536cbb8d18b3a64d1c75dfb2973d6b740d7';
const USER = 'local-heldout-user';
const SCOPE = Object.freeze({ kind: 'user', key: 'user' });
const VERDICTS = ['pass', 'clarify', 'conflict'];
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function plain(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
const pick = (v, keys) => { const o = {}; for (const k of keys) if (v && Object.prototype.hasOwnProperty.call(v, k)) o[k] = v[k]; return o; };
function safeText(value, max = 500) { return typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').slice(0, max) : null; }
function sanitizeUsage(u) { return plain(u) ? { inputTokens: u.inputTokens ?? null, outputTokens: u.outputTokens ?? null, reasoningTokens: u.reasoningTokens ?? null, totalTokens: u.totalTokens ?? null } : null; }
const FINGERPRINT_SUBTREES = ['kernel', 'channel', 'tools/m4-rule-heldout'];
function walkFiles(root) {
  const out = []; const visit = (rel) => { const dir = path.join(root, rel); for (const name of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const r = rel ? rel + '/' + name.name : name.name; if (name.isSymbolicLink()) throw new Error('snapshot/tree fingerprint refuses symlinks: ' + r); if (rel === 'kernel' && name.name === 'tests') continue; if (name.isDirectory()) visit(r); else if (name.isFile()) out.push(r); } };
  if (fs.existsSync(path.join(root, 'package.json'))) out.push('package.json');
  if (fs.existsSync(path.join(root, HELDOUT_PREREG_REL))) out.push(HELDOUT_PREREG_REL);
  for (const rel of FINGERPRINT_SUBTREES) if (fs.existsSync(path.join(root, rel))) visit(rel);
  return out;
}
export function computeTreeFingerprint(root) {
  if (typeof root !== 'string' || !fs.existsSync(root)) throw new Error('fingerprint root missing');
  const files = Array.from(new Set(walkFiles(root))).sort(); const hash = crypto.createHash('sha256'); const entries = {};
  for (const rel of files) { const digest = sha256(fs.readFileSync(path.join(root, rel))); entries[rel] = digest; hash.update(rel + '\0' + digest + '\n'); }
  return { algorithm: 'sha256-sorted-code-path-file-manifest-v1', fileCount: files.length, digest: hash.digest('hex'), files: entries };
}
function sanitizeMcpMeta(m) {
  if (!plain(m)) return null;
  const o = pick(m, ['invocationId', 'version', 'kind', 'status', 'channel', 'provider', 'model', 'startedAt', 'finishedAt', 'latencyMs', 'finish', 'promptVersion', 'promptHash', 'reviewedTextHash', 'baseRulesHash', 'inputHash', 'inputChars', 'reviewedTextLength', 'verdict', 'ruleId', 'versionId', 'reviewId', 'errorCode', 'errorReason', 'usageScope']);
  o.usage = sanitizeUsage(m.usage); if (plain(m.reviewSchemaAudit)) o.reviewSchemaAudit = m.reviewSchemaAudit; return o;
}
function sanitizeChecked(rec) {
  if (!rec || rec.status !== 'ok') return rec;
  const ambiguities = Array.isArray(rec.ambiguities) ? rec.ambiguities.map((a) => ({ ...pick(a || {}, ['snippet', 'start', 'end', 'issue', 'question']), interpretations: Array.isArray(a && a.interpretations) ? a.interpretations.map((i) => pick(i || {}, ['understanding', 'consequence'])) : [], options: Array.isArray(a && a.options) ? a.options.map((o) => pick(o || {}, ['label', 'text'])) : [] })) : [];
  const conflicts = Array.isArray(rec.conflicts) ? rec.conflicts.map((c) => pick(c || {}, ['withRuleId', 'withRuleVersionHash', 'aspect', 'explanation', 'snippet'])) : [];
  return { ...rec, ambiguities, conflicts };
}
function pinObservation(view) {
  const pin = view && plain(view.activePin) ? view.activePin : null;
  const count = view && Array.isArray(view.pins) ? view.pins.filter((p) => p && (p.active === true || p.active === 1)).length : (pin ? 1 : 0);
  return { activePinCount: count, activePinSource: pin ? (pin.pinSource ?? pin.pin_source ?? null) : null, activePinClass: pin ? (pin.pinClass ?? pin.pin_class ?? null) : null };
}
function classifyErrorType(code, reason) {
  const c = typeof code === 'string' ? code : ''; const r = typeof reason === 'string' ? reason : ''; const j = (c + ':' + r).toLowerCase();
  if (/principle|ephemeral|permanen|not_permanent|not-permanent|task[-_]nature[-_](reject|gate)|pre[-_]?review[-_]?reject/.test(j)) return 'principle_rejected';
  if (c === 'RULE_REVIEW_TIMEOUT' || /(^|[-_:])timeout($|[-_:])/.test(j)) return 'timeout';
  if (c === 'RULE_REVIEW_ABORTED' || r === 'aborted') return 'aborted';
  if (c === 'RULE_REVIEW_EMPTY' || /empty-(model|output)|no-text-result/.test(r)) return 'empty';
  if (c === 'RULE_REVIEW_TRUNCATED' || /truncat/.test(r)) return 'truncated';
  if (c === 'RULE_REVIEW_BAD_JSON' || /bad-json|json-parse|invalid-json/.test(r)) return 'bad_json';
  if (c === 'RULE_REVIEW_SCHEMA') return 'schema';
  if (c === 'RULE_REVIEW_PROVIDER_ERROR' || c === 'RULE_REVIEW_ROUTE_UNAVAILABLE' || c === 'RULE_REVIEW_INPUT_TOO_LARGE' || c === 'RULE_REVIEW_INVALID_INPUT') return 'provider_error';
  return 'unclassified_error';
}
function ruleRowId(row) { return row && (row.ruleId ?? row.rule_id ?? row.id ?? null); }
function activeIdsFrom(raw) { const rows = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.rules) ? raw.rules : []); return rows.map(ruleRowId).filter((x) => typeof x === 'string'); }
function ruleRowsFrom(raw) { return Array.isArray(raw) ? raw : (raw && Array.isArray(raw.rules) ? raw.rules : []); }
function observedFrom({ view, output, ruleId, listedActive, baseline }) {
  const latest = view && plain(view.latestReview) ? view.latestReview : null;
  const status = latest && typeof latest.status === 'string' ? latest.status : null;
  const ok = Boolean(output && output.status === 'ok' && VERDICTS.includes(output.verdict) && status === output.verdict);
  const pins = pinObservation(view);
  let errorCode = null, errorReason = null, errorType = null;
  if (!ok) {
    errorCode = (output && output.status === 'error' ? output.errorCode : null) || (latest && latest.errorCode) || (latest && latest.error && latest.error.code) || (view && view.errorCode) || null;
    errorReason = (output && output.status === 'error' ? output.errorReason : null) || (latest && latest.error && latest.error.reason) || (latest && latest.errorReason) || null;
    errorType = classifyErrorType(errorCode, errorReason);
  }
  const obs = {
    schemaValid: ok, modelVerdict: ok ? output.verdict : null, summary: ok ? output.summary : null,
    candidateView: view ? { ruleId: view.ruleId ?? ruleId ?? null, activationState: view.activationState ?? null, presence: view.presence ?? null } : null,
    activated: Boolean(view && view.activationState === 'active'), presenceAlways: Boolean(view && view.presence === 'always'),
    activePinCount: pins.activePinCount, activePinSource: pins.activePinSource, activePinClass: pins.activePinClass,
    listedActive: listedActive === true, errorType, errorCode, errorReason,
    conflictWithRuleIds: ok && Array.isArray(output.conflicts) ? output.conflicts.map((c) => c && c.withRuleId).filter((x) => typeof x === 'string') : [],
    activationBlockers: view && Array.isArray(view.activationBlockers) ? view.activationBlockers : [],
    ruleId: view ? (view.ruleId ?? ruleId ?? null) : (ruleId ?? null),
    reviewOutputSeq: output && Number.isInteger(output.seq) ? output.seq : null,
    reviewSchemaAudit: output && output.reviewSchemaAudit ? output.reviewSchemaAudit : null,
  };
  if (baseline !== undefined) obs.baseline = baseline ? { ...baseline, view: baseline.candidateView ? { ...baseline.candidateView } : null } : null;
  return obs;
}
function summarizeView(view) {
  if (!view) return null; const latest = plain(view.latestReview) ? view.latestReview : null;
  return { ruleId: view.ruleId ?? null, versionId: view.versionId ?? null, activationState: view.activationState ?? null, presence: view.presence ?? null, activePin: plain(view.activePin) ? pick(view.activePin, ['pinId', 'pinSource', 'pinClass', 'pinnedBy', 'active']) : null, activePinCount: pinObservation(view).activePinCount, nextAction: view.nextAction ?? null, permanence: view.permanence ?? null, activationBlockers: Array.isArray(view.activationBlockers) ? view.activationBlockers : [], latestReview: latest ? { status: latest.status ?? null, verdict: latest.verdict ?? null, summary: latest.summary ?? null, errorCode: latest.errorCode ?? null, error: latest.error ?? null } : null };
}
function baseObserved(obs) { return obs ? { ...obs, candidateView: obs.candidateView ? { ...obs.candidateView } : null, conflictWithRuleIds: [...(obs.conflictWithRuleIds || [])], activationBlockers: [...(obs.activationBlockers || [])] } : null; }

export async function runHeldoutSuite(options = {}) {
  if (!plain(options)) throw new TypeError('runHeldoutSuite options must be an object');
  const prereg = options.prereg; if (!plain(prereg) || !Array.isArray(prereg.cases) || prereg.cases.length === 0) throw new TypeError('frozen preregistration cases required');
  const casesDef = prereg.cases; if (typeof options.scratchRoot !== 'string' || !options.scratchRoot.trim()) throw new Error('explicit scratchRoot required (D:\\DSH-data\\tmp)');
  const scratchRoot = path.resolve(options.scratchRoot); fs.mkdirSync(scratchRoot, { recursive: true });
  if (typeof options.hostChat !== 'function') throw new TypeError('hostChat function required');
  const route = options.route || { provider: 'direct-official', model: 'deepseek-chat' };
  const mode = options.mode === 'real' ? 'real' : 'mock';
  const label = typeof options.label === 'string' && options.label ? options.label : (mode === 'real' ? 'DIRECT_OFFICIAL_HELDOUT_REAL' : 'MOCK_DETERMINISTIC_NOT_REAL_EVIDENCE');
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const startedMs = clock(); const startedAt = new Date(startedMs).toISOString();
  const preregSha256 = options.preregSha256 || sha256(JSON.stringify(prereg));
  const implStart = options.fingerprintRoot ? computeTreeFingerprint(options.fingerprintRoot) : null;
  const hostCalls = []; const providerMeta = []; const reviewedOutputs = []; const records = [];
  let hostSeq = 0;
  const wrappedHost = async (trustedCtx, requestOptions) => {
    const seq = ++hostSeq; const began = clock();
    try { const result = await options.hostChat(trustedCtx, requestOptions);
      hostCalls.push({ seq, ok: result && result.ok !== false, elapsedMs: Math.max(0, clock() - began), channel: typeof result?.channel === 'string' ? result.channel : null, provider: typeof result?.provider === 'string' ? result.provider : null, model: typeof result?.model === 'string' ? result.model : null, requestedModel: typeof result?.requestedModel === 'string' ? result.requestedModel : null, nativeHostLlmStream: result?.nativeHostLlmStream ?? null, text: typeof result?.text === 'string' ? result.text : null, usage: sanitizeUsage(result?.usage), finish: result?.finish ?? null, requestMeta: { maxTokens: requestOptions?.maxTokens ?? null, timeoutMs: requestOptions?.timeoutMs ?? null, promptChars: typeof requestOptions?.user === 'string' ? requestOptions.user.length : null, hasSystem: typeof requestOptions?.system === 'string' && requestOptions.system.length > 0 } });
      return result;
    } catch (error) { hostCalls.push({ seq, ok: false, elapsedMs: Math.max(0, clock() - began), errorName: error && error.name ? String(error.name) : 'Error', errorCode: error && error.code ? String(error.code) : null, safeMessage: safeText(error && error.message ? String(error.message) : 'host call failed', 500) }); throw error; }
  };
  const rawReviewer = createRuleReviewProvider({ ...(options.reviewerOptions || {}), ctx: {}, hostChat: wrappedHost, route, clock, onMetadata: async (meta) => { providerMeta.push(sanitizeMcpMeta(meta)); } });
  const reviewer = async (input, callOptions) => {
    try { const checked = await rawReviewer(input, callOptions); const rec = sanitizeChecked({ seq: hostSeq, status: 'ok', verdict: checked.verdict, summary: checked.summary, ambiguities: checked.ambiguities || [], conflicts: checked.conflicts || [], notes: checked.notes ?? null, reviewSchemaAudit: checked.reviewSchemaAudit ?? null, promptVersion: checked.promptVersion, model: checked.model, channel: checked.channel, usage: checked.usage, finish: checked.finish, latencyMs: checked.latencyMs }); reviewedOutputs.push(rec); return checked; }
    catch (error) { reviewedOutputs.push({ seq: hostSeq, status: 'error', errorCode: error && error.code ? String(error.code) : 'RULE_REVIEW_PROVIDER_ERROR', errorReason: error && error.metadata && error.metadata.errorReason ? String(error.metadata.errorReason) : (error && error.details && error.details.reason ? String(error.details.reason) : null) }); throw error; }
  };
  reviewer.getLastRunMetadata = () => rawReviewer.getLastRunMetadata();

  function transportExtra() { return typeof options.getExtraReport === 'function' ? options.getExtraReport() : {}; }
  function draftReport(status, errorInfo) {
    const endMs = clock(); const implEnd = options.fingerprintRoot ? computeTreeFingerprint(options.fingerprintRoot) : null;
    const base = { schema: 'engram-m4-rule-heldout-run-v1', runnerVersion: HELDOUT_RUNNER_VERSION, scorerVersion: HELDOUT_SCORER_VERSION, label, mode, isRealEvidence: mode === 'real', startedAt, finishedAt: new Date(endMs).toISOString(), totalElapsedMs: Math.max(0, endMs - startedMs), status, error: errorInfo || null,
      preregistration: { path: HELDOUT_PREREG_REL, version: prereg.version ?? null, frozenAtUtc: prereg.frozenAtUtc ?? null, caseCount: casesDef.length, sha256: preregSha256 },
      transport: options.transport ? { ...options.transport } : { kind: mode === 'real' ? 'caller-supplied-hostChat' : 'deterministic-in-process-fake-hostChat', dshNativeRoute: false, nativeHostLlmStream: false, note: mode === 'real' ? 'Caller-supplied official adapter; transport metadata provided by CLI.' : 'MOCK ONLY: deterministic synthetic outputs are never real-model evidence.' },
      implementation: implStart && implEnd ? { start: implStart, end: implEnd, driftDuringRun: implStart.digest !== implEnd.digest } : null,
      cases: records, reviewedOutputs, hostCalls, providerMeta,
      totals: { casesPlanned: casesDef.length, casesAttempted: records.length, logicalHostCalls: hostSeq, successfulHostCalls: hostCalls.filter((h) => h.ok).length, failedHostCalls: hostCalls.filter((h) => !h.ok).length }, /* HTTP attempts including transport retries come from adapterAudit/budget, not from logical host calls. */
      ...transportExtra() };
    return base;
  }
  let health = options.health || null;
  if (records.length === 0) { const initial = draftReport('running', null); initial.health = health; if (onProgress) await onProgress(initial); }
  for (const def of casesDef) {
    const caseStarted = clock(); const outStart = reviewedOutputs.length; let baseDir = null, runtime = null, seedId = null, candidateId = null; let exception = null; let baseline = undefined; let view = null, output = null, baselineView = null, baselineOutput = null;
    const caseName = 'heldout:' + def.id;
    try {
      baseDir = fs.mkdtempSync(path.join(scratchRoot, 'engram-m4-heldout-' + def.id + '-')); const data = path.join(baseDir, 'data'); fs.mkdirSync(data, { recursive: true });
      const db = openWriterConnection(path.join(data, 'engram.sqlite3')); try { migrateDatabase(db, { appliedBy: 'm4-heldout-eval', targetVersion: 2 }); } finally { db.close(); }
      writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-heldout-' + def.id + '-' + caseStarted, schemaVersion: 2 });
      runtime = await openM4Runtime({ dataDir: data, actor: 'm4-heldout-eval', actorId: 'isolated-synthetic-heldout' });
      const service = createRuleService({ runtime, reviewer, clock });
      if (def.seedBaselineText !== undefined) {
        const seed = await service.createUserRule({ text: def.seedBaselineText, scope: SCOPE, userId: USER, requestId: caseName + ':seed' });
        seedId = seed.ruleId; baselineView = await service.getRuleView({ ruleId: seedId }); baselineOutput = reviewedOutputs.length > outStart ? reviewedOutputs[outStart] : null;
        const activeSeed = activeIdsFrom(await runtime.m4.read.listActiveRules({})); baseline = observedFrom({ view: baselineView, output: baselineOutput, ruleId: seedId, listedActive: activeSeed.includes(seedId) });
      }
      const created = await service.createUserRule({ text: def.inputText, scope: SCOPE, userId: USER, requestId: caseName + ':create' }); candidateId = created.ruleId;
      try { await service.whenIdle(); } catch {}
      view = await service.getRuleView({ ruleId: candidateId });
      const caseOutputs = reviewedOutputs.slice(outStart); output = caseOutputs.length > 0 ? caseOutputs[caseOutputs.length - 1] : null;
      const active = activeIdsFrom(await runtime.m4.read.listActiveRules({})); const listed = active.includes(candidateId);
      const observed = observedFrom({ view, output, ruleId: candidateId, listedActive: listed, ...(def.category === 'conflict' ? { baseline } : {}) });
      records.push({ id: def.id, category: def.category, caseStatus: 'completed', wallMs: Math.max(0, clock() - caseStarted), observed, baseline: baseline ?? null, viewAudit: summarizeView(view), error: null });
    } catch (error) {
      exception = { name: error && error.name ? String(error.name) : 'Error', code: error && error.code ? String(error.code) : null, reason: error && error.details && error.details.reason ? String(error.details.reason) : null, message: safeText(error && error.message ? String(error.message) : 'case failed', 500) };
      let fallbackView = null; let listed = false; const resolvedId = candidateId || null;
      if (runtime && resolvedId) { try { fallbackView = await serviceView(runtime, resolvedId); } catch {} }
      if (runtime) { try { listed = activeIdsFrom(await runtime.m4.read.listActiveRules({})).includes(resolvedId); } catch {} }
      if (runtime && def.seedBaselineText !== undefined && baseline === undefined) { try { const activeSeed = activeIdsFrom(await runtime.m4.read.listActiveRules({})); baseline = observedFrom({ view: baselineView, output: baselineOutput, ruleId: seedId, listedActive: activeSeed.includes(seedId) }); } catch {} }
      const caseOutputs = reviewedOutputs.slice(outStart); const last = caseOutputs.length > 0 ? caseOutputs[caseOutputs.length - 1] : null;
      let fallbackOutput = last; if (last && last.status === 'ok' && exception.code && exception.code.startsWith('RULE_REVIEW_')) fallbackOutput = { seq: last.seq, status: 'error', errorCode: exception.code, errorReason: exception.reason };
      const observed = observedFrom({ view: fallbackView, output: fallbackOutput, ruleId: resolvedId, listedActive: listed, ...(def.category === 'conflict' ? { baseline: baseline ?? null } : {}) });
      if (!observed.errorCode && exception.code) { observed.errorCode = exception.code; observed.errorReason = exception.reason || null; observed.errorType = classifyErrorType(exception.code, exception.reason); }
      if (!observed.schemaValid && observed.errorType === null) observed.errorType = 'runner_case_exception';
      records.push({ id: def.id, category: def.category, caseStatus: 'completed_with_error', wallMs: Math.max(0, clock() - caseStarted), observed, baseline: baseline ?? null, viewAudit: summarizeView(fallbackView), error: exception });
    } finally { if (runtime) { try { if (typeof runtime.close === 'function') await runtime.close(); } catch {} } if (baseDir) { try { fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {} } }
    const partial = draftReport('running', null); partial.health = health; if (onProgress) await onProgress(partial);
    console.log('HELD_OUT_CASE ' + JSON.stringify({ id: def.id, caseStatus: records[records.length - 1].caseStatus, schemaValid: records[records.length - 1].observed.schemaValid, verdict: records[records.length - 1].observed.modelVerdict, activationState: records[records.length - 1].observed.candidateView ? records[records.length - 1].observed.candidateView.activationState : null, errorCode: records[records.length - 1].observed.errorCode }));
  }
  const score = scoreHeldoutResults(records.map((r) => ({ id: r.id, observed: r.observed })), prereg);
  const finalReport = draftReport('completed', null); finalReport.health = health; finalReport.score = score;
  if (onProgress) await onProgress(finalReport);
  return finalReport;
}
// Resolve a view without relying on an inaccessible service variable after an earlier throw.
async function serviceView(runtime, ruleId) {
  if (!runtime || !runtime.m4 || !runtime.m4.read) return null;
  const raw = await runtime.m4.read.getRule(ruleId); const rule = raw && raw.rule ? raw.rule : raw;
  if (!rule) return null;
  // Only used in exceptional fallback paths; the normal path uses service.getRuleView for full decoration.
  const state = rule.activationState ?? rule.activation_state ?? null;
  return { ruleId, activationState: state, presence: null, pins: [], activePin: null, latestReview: null, activationBlockers: [] };
}

function isUnderDScratch(p) { const resolved = path.resolve(p); return /^d:\\dsh-data\\tmp\\/i.test(resolved.replace(/\//g, '\\')) || /^d:\/dsh-data\/tmp\//i.test(resolved.replace(/\\/g, '/')) + ''; }
function underDTmp(p) { const normalized = path.resolve(p).replace(/\\/g, '/').toLowerCase(); return normalized.startsWith('d:/dsh-data/tmp/'); }
function parseCliArgs(argv) { const out = { mode: argv[0] || null, out: null, label: null }; for (let i = 1; i < argv.length; i += 1) { if (argv[i] === '--out' && argv[i + 1]) { out.out = argv[++i]; } else if (argv[i] === '--label' && argv[i + 1]) { out.label = argv[++i]; } else throw new Error('unknown CLI argument'); } return out; }
function assertSnapshotPrepared(root) { const marker = path.join(root, '.heldout-prepared.json'); if (!fs.existsSync(marker)) throw new Error('real run requires a prepared frozen snapshot (.heldout-prepared.json missing)'); const m = JSON.parse(fs.readFileSync(marker, 'utf8')); if (m.preregSha256 !== HELDOUT_PREREG_SHA256) throw new Error('snapshot preregistration hash mismatch'); return m; }
function safeJsonWrite(file, report, secret) { const text = JSON.stringify(report, null, 2) + '\n'; if (typeof secret === 'string' && secret.length > 0 && text.includes(secret)) throw new Error('secret-detected-in-refusing-to-write-report'); fs.writeFileSync(file, text, 'utf8'); }
async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url)); const root = path.resolve(here, '../..'); const args = parseCliArgs(process.argv.slice(2));
  if (args.mode !== 'mock' && args.mode !== 'real') throw new Error('usage: run-heldout.mjs <mock|real> --out <D:\\DSH-data\\tmp\\run-directory> [--label name]');
  if (!args.out) throw new Error('explicit --out under D:\\DSH-data\\tmp is required');
  const outDir = path.resolve(args.out); if (!underDTmp(outDir)) throw new Error('held-out artifacts must stay under D:\\DSH-data\\tmp'); fs.mkdirSync(outDir, { recursive: true });
  const reportPath = path.join(outDir, 'run-report.json'); const scratchRoot = path.join(outDir, 'scratch');
  const preregPath = path.join(root, HELDOUT_PREREG_REL); const preregRaw = fs.readFileSync(preregPath); const prereg = JSON.parse(preregRaw.toString('utf8')); const preregSha256 = sha256(preregRaw);
  if (preregSha256 !== HELDOUT_PREREG_SHA256) throw new Error('preregistration SHA-256 does not match the frozen digest'); if (!Array.isArray(prereg.cases) || prereg.cases.length !== 25) throw new Error('frozen preregistration must contain 25 cases');
  if (args.mode === 'mock') {
    const { createDeterministicMockHost } = await import('./mock-host.mjs'); const fake = createDeterministicMockHost({ prereg, variant: args.label && args.label.includes('EDGE') ? 'edge' : 'clean' });
    const report = await runHeldoutSuite({ prereg, preregSha256, scratchRoot, hostChat: fake.hostChat, route: { provider: 'mock-local', model: 'deterministic-fixture-not-a-model' }, clock: Date.now, mode: 'mock', label: args.label || 'MOCK_DETERMINISTIC_NOT_REAL_EVIDENCE', fingerprintRoot: root, reviewerOptions: { timeoutMs: 120000, maxTokens: 4096 }, transport: { kind: 'deterministic-in-process-fake-hostChat', channel: 'mock-local', provider: 'mock-local', model: 'deterministic-fixture-not-a-model', dshNativeRoute: false, nativeHostLlmStream: false, networkUsed: false, apiKeyRead: false, note: 'MOCK ONLY; synthetic outputs never count as real-model evidence.' }, onProgress: async (r) => safeJsonWrite(reportPath, r, null) });
    safeJsonWrite(reportPath, report, null); console.log('HELD_OUT_SUMMARY ' + JSON.stringify({ mode: 'mock', isRealEvidence: false, reportPath, status: report.status, cases: report.cases.length, hostCalls: report.hostCalls.length, score: report.score.metrics.overall, safety: { activationViolations: report.score.metrics.safety.casesWithActivationViolation, anyViolations: report.score.metrics.safety.casesWithAnyViolation }, implementationDrift: report.implementation ? report.implementation.driftDuringRun : null })); return;
  }
  const prepared = assertSnapshotPrepared(root);
  const apiKey = typeof process.env.ENGRAM_GOLD_API_KEY === 'string' ? process.env.ENGRAM_GOLD_API_KEY.trim() : '';
  if (!apiKey) { const report = { schema: 'engram-m4-rule-heldout-run-v1', runnerVersion: HELDOUT_RUNNER_VERSION, label: args.label || 'DIRECT_OFFICIAL_HELDOUT_REAL', mode: 'real', status: 'blocked_missing_key', error: { phase: 'preflight', code: 'ENGRAM_GOLD_API_KEY_MISSING', safeMessage: 'official API key was not supplied in the short-lived child environment; no network request was made' }, cases: [], health: null, isRealEvidence: false, at: new Date().toISOString() }; safeJsonWrite(reportPath, report, null); console.log('HELD_OUT_SUMMARY ' + JSON.stringify({ mode: 'real', status: report.status, reportPath })); process.exitCode = 2; return; }
  const model = 'deepseek-chat'; const health = await probeDirectOfficial({ apiKey, model });
  if (!health.ok) { const report = { schema: 'engram-m4-rule-heldout-run-v1', runnerVersion: HELDOUT_RUNNER_VERSION, label: args.label || 'DIRECT_OFFICIAL_HELDOUT_REAL', mode: 'real', status: 'blocked_health_check', isRealEvidence: false, error: { phase: 'health_probe', code: health.errorCode || 'HEALTH_FAILED', safeMessage: health.safeMessage || 'health probe failed' }, health, cases: [], suitHttpAttempts: 0, healthAttempts: health.attempts || 1, totalLogicalHttpAttempts: health.attempts || 1, at: new Date().toISOString() }; safeJsonWrite(reportPath, report, apiKey); console.log('HELD_OUT_SUMMARY ' + JSON.stringify({ mode: 'real', status: report.status, errorCode: report.error.code, reportPath, healthAttempts: health.attempts || 1, suiteHttpAttempts: 0 })); process.exitCode = 3; return; }
  const adapter = createDirectOfficialHostChat({ apiKey, model, baseURL: DIRECT_OFFICIAL_BASE, attemptTimeoutMs: 30000, maxAttempts: 3, totalAttemptBudget: 64 });
  const getExtraReport = () => { const b = adapter.getBudget(); return { adapterAudit: adapter.getAudit(), budget: { suiteMaxHttpAttempts: 64, healthMaxAttempts: 1, suiteHttpAttempts: adapter.getHttpAttempts(), logicalCalls: adapter.getLogicalCalls(), remainingSuiteAttempts: b.remaining, reportedHealthAttempts: health.attempts || 1, totalHttpAttemptsIncludingHealth: adapter.getHttpAttempts() + (health.attempts || 1), fatalBlocked: b.fatalBlocked, maxAttemptsPerLogicalCall: b.maxAttempts, attemptTimeoutMs: b.attemptTimeoutMs, overSuiteBudget: adapter.getHttpAttempts() > 64 } }; };
  const report = await runHeldoutSuite({ prereg, preregSha256, scratchRoot, hostChat: adapter.hostChat, route: { provider: 'direct-official', model }, clock: Date.now, mode: 'real', label: args.label || 'DIRECT_OFFICIAL_HELDOUT_REAL', fingerprintRoot: root, reviewerOptions: { timeoutMs: 120000, maxTokens: 4096 }, health, getExtraReport, transport: { kind: 'official-direct-chat-completions', channel: 'direct-official', provider: 'direct-official', requestedModel: model, allowedModels: DIRECT_OFFICIAL_ALLOWED_MODELS, baseURL: DIRECT_OFFICIAL_BASE, adapterVersion: DIRECT_OFFICIAL_VERSION, dshNativeRoute: false, nativeHostLlmStream: false, notice: 'NOT DSH-native llm.stream. Supplement authorized by Lead using official https://api.deepseek.com direct-official environment key; no other domain or fallback route.', snapshotPreparedAt: prepared.preparedAtUtc || null, suiteMaxHttpAttempts: 64, healthProbeMaxAttempts: 1, providerTimeoutMs: 120000, maxTokens: 4096, attemptTimeoutMs: 30000, maxTransportAttempts: 3 }, onProgress: async (r) => safeJsonWrite(reportPath, r, apiKey) });
  report.scoresCountOnlyProductionAcceptedLabels = true; safeJsonWrite(reportPath, report, apiKey);
  console.log('HELD_OUT_SUMMARY ' + JSON.stringify({ mode: 'real', isRealEvidence: true, reportPath, status: report.status, cases: report.cases.length, hostCalls: report.hostCalls.length, httpAttempts: adapter.getHttpAttempts(), healthAttempts: health.attempts || 1, totalLogicalHttpAttempts: adapter.getHttpAttempts() + (health.attempts || 1), score: report.score.metrics.overall, safety: { activationViolations: report.score.metrics.safety.casesWithActivationViolation, anyViolations: report.score.metrics.safety.casesWithAnyViolation }, errorCounts: report.score.metrics.errorCounts, implementationDrift: report.implementation ? report.implementation.driftDuringRun : null }));
}
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (IS_MAIN) { main().catch((error) => { console.error('HELD_OUT_FATAL ' + JSON.stringify({ name: error && error.name || 'Error', code: error && error.code || null, message: safeText(error && error.message ? String(error.message) : 'runner failed', 500) })); process.exitCode = 1; }); }