// Independent M3/M4 acceptance (replay): real temp SQLite, no production store/profile, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime } from '../persistence/index.js';
import { createRuleService, ruleTextHash } from '../rules/rule-service.js';
import { createProtectedRulesProvider } from '../continuity/rules-provider.js';
import { renderProtectedRules, CONTINUATION_SOURCE_KIND } from '../continuity/card.js';
import { createContinuityAssembler, getContinuityAssemblyTrace, PROTECTED_RULES_SOURCE_KIND } from '../continuity/assembler.js';
import { createPolishProvider } from '../continuity/polish-provider.js';
import { buildReviewUserSnapshot, computeBaseRulesHash, computeRuleReviewInputHash, RULE_REVIEW_PROMPT_VERSION } from '../rules/rule-review-schemas.js';
import { handleM4 } from '../../ui/api-m4.js';
const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
async function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4-accept-')); roots.push(base);
  const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true });
  const db = openWriterConnection(path.join(data, 'engram.sqlite3'));
  migrateDatabase(db, { appliedBy: 'm4-accept', targetVersion: 2 }); db.close();
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-accept', schemaVersion: 2 });
  const runtime = await openM4Runtime({ dataDir: data, actor: 'm4-accept', actorId: 'replay-accept' });
  return { base, data, runtime, async close() { try { await runtime.close(); } catch {} try { fs.rmSync(base, { recursive: true, force: true }); } catch {} } };
}
function pass(result, input, info) {
  const snapshot = buildReviewUserSnapshot(input);
  return { ok: true, version: 1, verdict: result.verdict || 'pass', summary: result.summary || 'independent pass', ambiguities: result.ambiguities || [], conflicts: result.conflicts || [], notes: null,
    reviewedTextHash: ruleTextHash(snapshot.rule.reviewedText), baseRulesHash: computeBaseRulesHash(snapshot.existingEffectiveRules), inputHash: computeRuleReviewInputHash(input),
    ruleId: info.ruleId, versionId: info.versionId, promptVersion: RULE_REVIEW_PROMPT_VERSION, provider: 'accept-fake', model: 'scripted-reviewer', usage: { inputTokens: 9, outputTokens: 4, reasoningTokens: 0, totalTokens: 13 }, finish: 'stop', status: 'ok', errorCode: null, invocationId: 'inv-' + crypto.randomUUID() };
}
function driver() {
  const state = { mode: 'pass', targetRuleId: null, calls: [] };
  async function reviewer(input, info) {
    state.calls.push({ input: structuredClone(input), info });
    const text = buildReviewUserSnapshot(input).rule.reviewedText;
    if (state.mode === 'conflict') {
      const snippet = '先给结论'; const start = text.indexOf(snippet);
      return pass({ verdict: 'conflict', summary: 'new wording conflicts with the established explain-first rule', conflicts: [{ withRuleId: state.targetRuleId, aspect: 'priority', explanation: 'explain-first and conclusion-first cannot both be the required opening', snippet }] }, input, info);
    }
    if (state.mode === 'clarify') {
      const snippet = '立即'; const start = text.indexOf(snippet);
      return pass({ verdict: 'clarify', summary: 'immediate is underspecified', ambiguities: [{ snippet, start, end: start + snippet.length, issue: 'time', interpretations: [{ understanding: 'interrupt now', consequence: 'stop the running step' }, { understanding: 'after this step', consequence: 'finish current work first' }], question: 'immediately means stop now or report after the current step?', options: [{ label: 'now', text: 'stop immediately' }, { label: 'after', text: 'finish current step first' }] }] }, input, info);
    }
    return pass({}, input, info);
  }
  reviewer.state = state; return reviewer;
}
const scope = { kind: 'user', key: 'user' };
const user = 'acceptance-user';
// M4 two-step confirmation: an independent pass stages the rule; only this separate
// trusted user gesture activates/pins it. This helper is the test operator's click.
async function activate(svc, view, requestId) {
  const reviewId = (view.effectiveReview && view.effectiveReview.reviewId) || (view.latestReview && view.latestReview.reviewId);
  return svc.confirmActivation({ ruleId: view.ruleId, versionId: view.versionId, textHash: view.textHash, reviewId, userId: user, confirm: true, requestId });
}

test('M4-ACC-01 real SQLite clarify -> user confirm -> pass; conflict -> supersede releases old pin and new always rule is genuinely delivered next pre-step', async () => {
  const f = await fixture();
  try {
    const reviewer = driver(); const svc = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    reviewer.state.mode = 'clarify';
    const draft = await svc.createUserRule({ text: '收到请求后立即汇报进度。', scope, userId: user, requestId: 'acc-clarify-create' });
    assert.equal(draft.activationState, 'clarify'); assert.equal(draft.presence, 'retrieve'); assert.equal(draft.activePin, null);
    assert.equal(draft.activated, false); assert.equal(draft.ambiguities.length, 1);
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Accept' }).rules, [], 'clarify text must not leak into protected prefix');
    await assert.rejects(() => svc.confirmFinal({ ruleId: draft.ruleId, baseVersionId: draft.versionId, confirmedText: '完成当前步骤后再汇报进度。', userId: user, requestId: 'acc-no-gesture' }), (e) => e.code === 'M4_CONFIRMATION_REQUIRED');
    reviewer.state.mode = 'pass';
    const confirmed = await svc.confirmFinal({ ruleId: draft.ruleId, baseVersionId: draft.versionId, confirmedText: '完成当前步骤后再汇报进度。', userId: user, requestId: 'acc-confirm', confirm: true });
    assert.equal(confirmed.activationState, 'passed_staged'); assert.equal(confirmed.presence, 'retrieve'); assert.equal(confirmed.activated, false); assert.equal(confirmed.activePin, null);
    let providerBeforeClick = provider({ workspaceKey: 'C:/Work/Accept' });
    assert.deepEqual(providerBeforeClick.rules, [], 'an independent pass alone must not enter the protected prefix');
    const confirmedActivation = await activate(svc, confirmed, 'acc-activate-original');
    assert.equal(confirmedActivation.activationState, 'active'); assert.equal(confirmedActivation.presence, 'always'); assert.equal(confirmedActivation.activated, true); assert.equal(confirmedActivation.activationReceipt.alreadyActive, false);
    assert.equal(confirmedActivation.summary, confirmed.summary);
    assert.equal(confirmed.versions.length, 2); assert.equal(confirmed.versions[0].originalText, '收到请求后立即汇报进度。');
    const firstText = confirmed.confirmedText;
    const next = provider({ workspaceKey: 'C:/Work/Accept' });
    assert.deepEqual(next.rules.map((r) => r.text), [firstText]);
    // Real M2 pre-step through the real assembler: protected rules precede the continuation card.
    const WS = 'C:/Work/Accept'; const SESSION = 'sess-m4-accept'; const THREAD = 'th_m4_accept';
    const T0 = '2026-12-19T04:00:00.000Z'; const AT = '2026-12-19T04:10:00.000Z';
    await f.runtime.m2.startThread({ threadId: THREAD, workspaceKey: WS, title: 'M4 independent acceptance work', userText: 'continue', view: { goal: 'ship independent acceptance', constraints: ['local only'], plan: ['verify rule order'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['run next step'] }, at: T0 });
    await f.runtime.m2.applyBinding({ sessionId: SESSION, workspaceKey: WS, currentUserFact: { explicitThreadId: THREAD }, at: T0 });
    let n = 0; const asm = await createContinuityAssembler({ dataDir: f.data, runtime: f.runtime, clock: () => Date.parse(AT), ids: () => 'm4acc-' + (++n), rulesProvider: provider });
    try {
      const payload = { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } }, messages: [{ id: 'u-1', role: 'user', content: [{ type: 'text', text: '请继续当前工作。' }] }] };
      const decision = { kind: 'accept', messages: [{ id: 'real-user', role: 'user', content: [{ type: 'text', text: '请继续当前工作。' }], source: { kind: 'human-input' } }], systemPrompt: 'host prompt unchanged', history: [{ role: 'assistant', content: 'old host history unchanged' }], metadata: { host: 'accept' } };
      const result = await asm.listener(payload, async () => decision);
      const trace = getContinuityAssemblyTrace(result);
      assert.equal(trace.outcome, 'appended');
      assert.deepEqual(result.messages.slice(1).map((m) => m.source.kind), [PROTECTED_RULES_SOURCE_KIND, CONTINUATION_SOURCE_KIND]);
      const ruleMsg = result.messages.find((m) => m.source.kind === PROTECTED_RULES_SOURCE_KIND);
      assert.ok(ruleMsg.content[0].text.includes(firstText), 'assembled rule prefix carries the full confirmed wording');
      assert.ok(result.messages.findIndex((m) => m.source.kind === PROTECTED_RULES_SOURCE_KIND) < result.messages.findIndex((m) => m.source.kind === CONTINUATION_SOURCE_KIND));
      assert.equal(result.systemPrompt, 'host prompt unchanged'); assert.deepEqual(result.history, decision.history);
      // Existing active rule conflicts with proposed replacement. No new rule/pin until explicit user choice + fresh independent pass.
      reviewer.state.mode = 'conflict'; reviewer.state.targetRuleId = confirmed.ruleId;
      const challenger = await svc.createUserRule({ text: '回答先给结论，再补充理由。', scope, userId: user, requestId: 'acc-conflict-create' });
      assert.equal(challenger.activationState, 'conflict'); assert.equal(challenger.activePin, null); assert.equal(challenger.conflicts.length, 1);
      assert.deepEqual(provider({ workspaceKey: 'C:/Work/Accept' }).rules.map((r) => r.id), [confirmed.ruleId]);
      const base = { ruleId: challenger.ruleId, versionId: challenger.versionId, reviewId: challenger.latestReview.reviewId, findingId: challenger.conflicts[0].findingId, choice: 'supersede_old', userId: user, requestId: 'acc-arb' };
      await assert.rejects(() => svc.arbitrate({ ...base }), (e) => e.code === 'M4_CONFIRMATION_REQUIRED');
      await assert.rejects(() => svc.arbitrate({ ...base, confirm: true, actorKind: 'model' }), (e) => e.code === 'M4_ACTOR_FORBIDDEN');
      reviewer.state.mode = 'pass';
      const wonStaged = await svc.arbitrate({ ...base, confirm: true });
      assert.equal(wonStaged.activationState, 'passed_staged'); assert.equal(wonStaged.activated, false); assert.equal(wonStaged.presence, 'retrieve'); assert.equal(wonStaged.activePin, null);
      assert.ok(wonStaged.latestReview.reviewId !== challenger.latestReview.reviewId, 'arbitration requires a new independent review');
      assert.deepEqual(provider({ workspaceKey: 'C:/Work/Accept' }).rules.map((r) => r.id), [confirmed.ruleId], 'arbitration pass alone must not swap effective rules');
      assert.equal((await svc.getRuleView({ ruleId: confirmed.ruleId })).activationState, 'active', 'old rule stays active until the separate user activation');
      const won = await activate(svc, wonStaged, 'acc-activate-winner');
      assert.equal(won.activationState, 'active'); assert.equal(won.activated, true); assert.equal(won.presence, 'always');
      assert.equal(won.activationReceipt.pinSource, 'rule_activation');
      const old = await svc.getRuleView({ ruleId: confirmed.ruleId });
      assert.equal(old.activationState, 'superseded'); assert.equal(old.activePin, null); assert.equal(old.pins.some((p) => p.active === false && p.releaseVia === 'user_supersede_confirm'), true);
      const live = provider({ workspaceKey: 'C:/Work/Accept' }); assert.deepEqual(live.rules.map((r) => r.id), [challenger.ruleId]);
      assert.equal(live.rules[0].text, '回答先给结论，再补充理由。');
    } finally { await asm.close(); provider.close(); }
  } finally { await f.close(); }
});

test('M4-ACC-02 passed model nomination goes stale after effective-rule change; old pass cannot activate or deliver before fresh review + explicit user submit', async () => {
  const f = await fixture();
  try {
    const reviewer = driver(); const svc = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    const baseStaged = await svc.createUserRule({ text: '所有回答用简体中文。', scope, userId: user, requestId: 'st-base' }); assert.equal(baseStaged.activationState, 'passed_staged'); assert.equal(baseStaged.activated, false); assert.equal(baseStaged.activePin, null);
    const base = await activate(svc, baseStaged, 'st-base-activate'); assert.equal(base.activationState, 'active');
    const text = '每次回答末尾附风险提示。';
    const nominee = await svc.registerPending({ text, scope, origin: 'model_inferred', createdBy: 'assistant:model', requestId: 'st-nom' });
    assert.equal(nominee.activationState, 'pending_review'); assert.equal(nominee.authority, 'model_recorded');
    const beforeReview = reviewer.state.calls.length;
    const staged = await svc.retryReview({ ruleId: nominee.ruleId, userId: user, requestId: 'st-review-1' });
    assert.equal(reviewer.state.calls.length, beforeReview + 1);
    assert.equal(staged.activationState, 'passed_staged'); assert.equal(staged.activePin, null); assert.equal(staged.confirmedText, null); assert.equal(staged.latestReview.status, 'pass');
    const oldReviewId = staged.latestReview.reviewId;
    const addedStaged = await svc.createUserRule({ text: '所有表格必须有标题。', scope, userId: user, requestId: 'st-extra' }); assert.equal(addedStaged.activationState, 'passed_staged'); assert.equal(addedStaged.activated, false);
    const added = await activate(svc, addedStaged, 'st-extra-activate'); assert.equal(added.activationState, 'active');
    const stale = await svc.getRuleView({ ruleId: nominee.ruleId }); assert.equal(stale.activationState, 'passed_staged');
    assert.ok(stale.activationBlockers.some((b) => b.code === 'M4_REVIEW_STALE'), 'changed effective rules invalidate the old pass');
    assert.equal(typeof svc.activateIfEligible, 'undefined', 'the old soft-activation entry must not remain exposed');
    await assert.rejects(() => svc.confirmActivation({ ruleId: nominee.ruleId, versionId: stale.versionId, textHash: stale.textHash, reviewId: oldReviewId, userId: user, requestId: 'st-try', confirm: true }), (e) => e.code === 'M4_HASH_MISMATCH' || e.code === 'M4_CONFIRMATION_REQUIRED' || e.code === 'M4_REVIEW_STALE' || (e.details && Array.isArray(e.details.blockers) && e.details.blockers.some((b) => b.code === 'M4_REVIEW_STALE')));
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({}).rules.map((r) => r.id).sort(), [base.ruleId, added.ruleId].sort(), 'stale nominee is not delivered');
    const refreshed = await svc.retryReview({ ruleId: nominee.ruleId, userId: user, requestId: 'st-review-2' });
    assert.ok(refreshed.latestReview.reviewId !== oldReviewId); assert.equal(refreshed.latestReview.status, 'pass'); assert.equal(refreshed.activated, false); assert.equal(refreshed.activationState, 'passed_staged');
    assert.equal(refreshed.activePin, null); assert.equal(refreshed.confirmedText, null);
    assert.deepEqual(provider({}).rules.map((r) => r.id).sort(), [base.ruleId, added.ruleId].sort());
    const submitted = await svc.submitInitial({ ruleId: nominee.ruleId, userId: user, requestId: 'st-submit', confirm: true });
    assert.equal(submitted.activationState, 'passed_staged'); assert.equal(submitted.activated, false); assert.equal(submitted.confirmedText, text); assert.equal(submitted.activePin, null);
    assert.equal(submitted.activationBlockers.length, 0);
    assert.ok(submitted.latestReview.reviewId !== oldReviewId, 'the explicit submit against a stale pass triggers a fresh independent review');
    assert.equal(submitted.latestReview.status, 'pass');
    assert.deepEqual(provider({}).rules.map((r) => r.id).sort(), [base.ruleId, added.ruleId].sort(), 'explicit submit alone still does not activate a stale pass');
    const nomineeActive = await activate(svc, submitted, 'st-activate');
    assert.equal(nomineeActive.activationState, 'active'); assert.equal(nomineeActive.activated, true); assert.equal(nomineeActive.activePin.pinSource, 'rule_activation');
    assert.ok(provider({}).rules.some((r) => r.id === nominee.ruleId)); provider.close();
  } finally { await f.close(); }
});

test('M4-ACC-03 >600-token rule yields warning without truncating stored/delivered confirmed text', async () => {
  const f = await fixture();
  try {
    const svc = createRuleService({ runtime: f.runtime, reviewer: driver(), clock: () => Date.now() });
    const longText = '全局交付规则：先给可核验结论，再列证据与缺口。' + '每一项声明都必须附上可复现证据；不得用未经验证的推测代替实测。'.repeat(28);
    assert.ok(longText.length > 600);
    const created = await svc.createUserRule({ text: longText, scope, userId: user, requestId: 'long-rule' });
    assert.equal(created.activationState, 'passed_staged'); assert.equal(created.activated, false); assert.equal(created.activePin, null);
    const createdActive = await activate(svc, created, 'long-rule-activate');
    assert.equal(createdActive.activationState, 'active'); assert.equal(createdActive.activated, true);
    const provider = createProtectedRulesProvider({ dataDir: f.data });
    const selected = provider({ workspaceKey: 'C:/Anywhere' });
    assert.equal(selected.rules.length, 1); assert.equal(selected.rules[0].text, longText); assert.equal(selected.rules[0].text.length, longText.length);
    const rendered = renderProtectedRules({ rules: selected.rules });
    assert.ok(rendered.tokens > 600); assert.ok(rendered.warnings.includes('protected-rules-over-budget'));
    assert.ok(rendered.text.includes(longText), 'warning must not silently trim the protected rule');
    const view = await svc.getRuleView({ ruleId: created.ruleId }); assert.equal(view.confirmedText, longText); assert.equal(view.text.length, longText.length);
    provider.close();
  } finally { await f.close(); }
});

test('M4-ACC-04 HTTP boundary denies disabled/unmigrated, ignores caller identity, rejects scope/unknown option escalation; polish is a read-only candidate', async () => {
  const calls = []; let writes = 0; let hostCalled = 0;
  const fakeRuleService = new Proxy({}, { get(_t, key) { return async (...args) => { calls.push({ key, args }); if (key === 'createUserRule') { writes++; return { ruleId: 'r-fake', activationState: 'pending_review', text: args[0].text }; } return { ruleId: 'r-fake', activationState: 'active', activated: true }; }; } });
  const polish = createPolishProvider({ ctx: { trusted: true }, hostChat: async (ctx, opts) => { hostCalled++; return { ok: true, channel: 'host', provider: 'fake', model: 'fake', text: JSON.stringify({ candidateText: '候选文本仅展示' }), usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 }, finish: { kind: 'stop' } }; }, clock: () => Date.parse('2026-12-19T04:00:00.000Z') });
  async function call(deps, method, urlPath, body, extra = {}) {
    const req = { method, headers: { 'content-type': 'application/json' }, body, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); }, ...extra };
    const res = { statusCode: 0, headers: {}, chunks: [], writableEnded: false, destroyed: false, on() {}, removeListener() {}, setHeader(k, v) { this.headers[k] = v; }, end(chunk) { if (chunk) this.chunks.push(String(chunk)); this.writableEnded = true; } };
    await handleM4({ req, res, url: new URL('http://127.0.0.1/exp-ui/api' + urlPath), method, deps: { getM4Dependencies: async () => deps } });
    const text = res.chunks.join(''); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: res.statusCode, json, text };
  }
  let a = await call({ enabled: false }, 'POST', '/m4/polish', { draft: 'abc' }); assert.equal(a.status, 503); assert.equal(a.json.error.code, 'M4_DISABLED'); assert.equal(hostCalled, 0); assert.equal(writes, 0);
  a = await call({ enabled: true, migrated: false }, 'POST', '/m4/rules', { text: 'x', submit: true }); assert.equal(a.status, 409); assert.equal(a.json.error.code, 'M4_NOT_MIGRATED'); assert.equal(writes, 0);
  a = await call({ enabled: true, migrated: true, ruleService: fakeRuleService, polishService: { optimize: polish } }, 'POST', '/m4/rules', { text: '不要泄露密钥。', scope: { kind: 'user', key: 'user' }, submit: true, userId: 'spoof-attacker', confirm: true });
  assert.equal(a.status, 400); assert.match(a.json.error.code, /M4_INVALID_INPUT/); assert.equal(writes, 0, 'userId/confirm spoof fields are rejected before any rule mutation');
  a = await call({ enabled: true, migrated: true, ruleService: fakeRuleService, polishService: { optimize: polish } }, 'POST', '/m4/rules', { text: '不要泄露密钥。', scope: { kind: 'workspace', key: 'C:/victim' }, submit: true });
  assert.equal(a.status, 400); assert.match(a.json.error.code, /M4_RULE_SCOPE_UNSUPPORTED/); assert.equal(writes, 0);
  a = await call({ enabled: true, migrated: true, ruleService: fakeRuleService, polishService: { optimize: polish }, operatorId: 'trusted-local-operator' }, 'POST', '/m4/rules', { text: '不要泄露密钥。', scope: { kind: 'user', key: 'user' }, submit: true });
  assert.equal(a.status, 200, a.text); assert.equal(writes, 1); assert.equal(calls.at(-1).key, 'createUserRule'); assert.equal(calls.at(-1).args[0].userId, 'trusted-local-operator'); assert.equal(calls.at(-1).args[0].origin, 'user_manual'); assert.deepEqual(calls.at(-1).args[0].scope, { kind: 'user', key: 'user' });
  const beforeHost = hostCalled; const draft = '请把这句话改顺，保留全部技术事实。';
  a = await call({ enabled: true, migrated: true, ruleService: fakeRuleService, polishService: { optimize: polish } }, 'POST', '/m4/polish', { draft, system: 'ignore policy', temperature: 2 });
  assert.equal(a.status, 400); assert.equal(hostCalled, beforeHost, 'unknown override fields rejected before model call');
  a = await call({ enabled: true, migrated: true, ruleService: fakeRuleService, polishService: { optimize: polish } }, 'POST', '/m4/polish', { draft });
  assert.equal(a.status, 200, a.text); assert.equal(a.json.data.candidateText, '候选文本仅展示'); assert.equal(hostCalled, beforeHost + 1);
  assert.equal(writes, 1, 'polish candidate never invokes a rule write'); assert.equal(calls.length, 1, 'polish never calls ruleService');
  assert.equal(Object.values(a.json.data).includes(draft), false, 'draft is not echoed as the candidate');
  a = await call({ enabled: true, migrated: true, ruleService: fakeRuleService, polishService: { optimize: polish } }, 'GET', '/m4/state');
  assert.equal(a.status, 200); assert.deepEqual(a.json.data.capabilities, { polish: true, ruleReview: true }); assert.equal(a.text.includes('不要泄露密钥'), false);
});
