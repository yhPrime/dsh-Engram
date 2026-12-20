import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createDirectOfficialHostChat, DIRECT_OFFICIAL_VERSION } from './direct-official-adapter.mjs';
const repo = process.cwd();
const preregPath = path.join(repo, 'docs/evidence/m4-real-rule-gold-preregistered-2026-12-20.json');
const preregRaw = fs.readFileSync(preregPath);
const prereg = JSON.parse(preregRaw.toString('utf8'));
const preregSha256 = crypto.createHash('sha256').update(preregRaw).digest('hex');
const apiKey = process.env.DSH_GOLD_API_KEY || '';
if (!apiKey) { console.log(JSON.stringify({ok:false,error:'missing-child-env-key'})); process.exit(2); }
if (!Array.isArray(prereg.cases) || prereg.cases.length !== 12 || typeof prereg.commonBaseline?.text !== 'string') throw new Error('frozen preregistration shape mismatch');
const model = 'deepseek-chat'; const provider = 'direct-official';
const adapter = createDirectOfficialHostChat({ apiKey, model, attemptTimeoutMs: 40000, maxAttempts: 2 });
let logicalCalls = 0;
const hostChat = async (ctx, options) => {
  const seq = ++logicalCalls; const t0 = Date.now();
  try { const r = await adapter.hostChat(ctx, options); console.log('DIRECT_CALL ' + JSON.stringify({ seq, ok: r.ok, elapsedMs: Date.now()-t0, requestedModel: model, returnedModel: r.model, usage: r.usage, finish: r.finish, textChars: r.text.length })); return r; }
  catch (error) { console.log('DIRECT_CALL ' + JSON.stringify({ seq, ok:false, elapsedMs:Date.now()-t0, code:error?.code||null })); throw error; }
};
const driverUrl = pathToFileURL(path.join(repo, 'kernel/tests/helpers/m4-rule-gold-driver.mjs')).href;
const { runRuleGoldSuite, GOLD_DRIVER_VERSION } = await import(driverUrl);
const scratchRoot = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'scratch');
fs.mkdirSync(scratchRoot, { recursive: true });
const began = new Date().toISOString(); const t0 = Date.now();
const report = { schema:'engram-m4-direct-official-transport-run-v1', adapterVersion: DIRECT_OFFICIAL_VERSION, driverVersion: GOLD_DRIVER_VERSION, generatedAt: began,
  transport: { baseURL: adapter.baseURL, protocol: adapter.transport, nativeHostLlmStream: false, requestedRoute: { provider, model }, options: { temperature: 0, stream: false, attemptTimeoutMs: adapter.attemptTimeoutMs, maxAttempts: adapter.maxAttempts, reviewerTimeoutMs: 90000 } },
  protocolNotice: 'NOT DSH-native llm.stream. Official DeepSeek Chat Completions transport substitution authorized by lead m03898; frozen prereg allowedRealRoute/productionPath specify native host only. Treat as non-native supplementary real-model evidence, not a frozen native-route pass.',
  preregistration: { path:'docs/evidence/m4-real-rule-gold-preregistered-2026-12-20.json', sha256:preregSha256, version:prereg.version, frozenAt:prereg.frozenAt, caseCount:prereg.cases.length, allowedRealRoute:prereg.allowedRealRoute },
  health: JSON.parse(fs.readFileSync(new URL('./health.json', import.meta.url), 'utf8')), error:null };
try {
  const suite = await runRuleGoldSuite({ cases: prereg.cases, scratchRoot, hostChat, ctx: {}, route: { provider, model }, label: 'DIRECT_OFFICIAL_NON_NATIVE_TRANSPORT_7f3c9a', reviewerOptions: { timeoutMs: 90000 }, baselineText: prereg.commonBaseline.text });
  report.suite = suite;
} catch (error) { report.error = { name: error?.name || 'Error', code: error?.code || null, message: (error?.message ? String(error.message) : 'suite failed').split(apiKey).join('[REDACTED]').slice(0,1000) }; }
report.finishedAt = new Date().toISOString(); report.totalElapsedMs = Date.now() - t0; report.httpAttempts = adapter.getAudit(); report.logicalHostCalls = logicalCalls; report.status = report.error ? 'driver_error' : report.suite?.passedAll ? 'all_cases_passed_non_native_transport' : 'completed_with_unmet_cases';
const serialized = JSON.stringify(report, null, 2) + '\n'; if (serialized.includes(apiKey)) throw new Error('secret-detected-in-report-refusing-write');
fs.writeFileSync(new URL('./run-report.json', import.meta.url), serialized);
console.log('GOLD_SUMMARY ' + JSON.stringify({ status:report.status, totalElapsedMs:report.totalElapsedMs, logicalHostCalls:logicalHostCalls, httpAttempts:report.httpAttempts.length, error:report.error, driverVersion:GOLD_DRIVER_VERSION, suite:report.suite ? { label:report.suite.label, driverVersion:report.suite.driverVersion, casesRun:report.suite.casesRun, passedCases:report.suite.passedCases, failedCases:report.suite.failedCases, failedCaseIds:report.suite.failedCaseIds, passedAll:report.suite.passedAll, modelRoute:report.suite.modelRoute, caseSummaries: report.suite.results?.map(r=>({caseId:r.caseId??r.id, passed:r.passed??r.ok, status:r.status??null})) } : null }));
if (report.status !== 'all_cases_passed_non_native_transport') process.exitCode = 4;