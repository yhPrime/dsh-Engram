import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime } from '../persistence/index.js';
import { createRuleService, ruleTextHash } from '../rules/rule-service.js';
import { createProtectedRulesProvider } from '../continuity/rules-provider.js';
import { RULE_REVIEW_PROMPT_VERSION, RULE_REVIEW_PROMPT_HASH } from '../rules/rule-review-provider.js';
import { buildReviewUserSnapshot, computeBaseRulesHash, computeRuleReviewInputHash } from '../rules/rule-review-schemas.js';

// Isolated temp SQLite only. No real profile, .exp, model, or host process is touched.
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
async function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4-safe-'));
  roots.push(base);
  const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true });
  const db = openWriterConnection(path.join(data, 'engram.sqlite3'));
  migrateDatabase(db, { appliedBy: 'm4-safe-confirm-test', targetVersion: 2 }); db.close();
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-safe', schemaVersion: 2 });
  const runtime = await openM4Runtime({ dataDir: data, actor: 'm4-safe-confirm-test', actorId: 'test' });
  return { base, data, runtime, async close() { try { await runtime.close(); } catch {} try { fs.rmSync(base, { recursive: true, force: true }); } catch {} } };
}
function passResult(input, info) {
  const snapshot = buildReviewUserSnapshot(input);
  return {
    ok: true, version: 1, verdict: 'pass', summary: 'clear durable rule', ambiguities: [], conflicts: [], notes: null,
    reviewedTextHash: sha(snapshot.rule.reviewedText), baseRulesHash: computeBaseRulesHash(snapshot.existingEffectiveRules), inputHash: computeRuleReviewInputHash(input),
    ruleId: info.ruleId, versionId: info.versionId, promptVersion: RULE_REVIEW_PROMPT_VERSION, promptHash: RULE_REVIEW_PROMPT_HASH,
    provider: 'fake', model: 'fake-reviewer', usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, totalTokens: 15 },
    finish: 'stop', status: 'ok', errorCode: null, invocationId: 'inv-fake-' + Math.random(), startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), latencyMs: 0,
  };
}
function reviewOf(view) { return view.effectiveReview || view.latestReview; }
function confirmArgs(view, overrides = {}) {
  return { ruleId: view.ruleId, versionId: view.versionId, textHash: view.textHash, reviewId: reviewOf(view).reviewId, userId: 'user-1', confirm: true, ...overrides };
}
async function stagedView(service, created) { await service.whenIdle(); return service.getRuleView({ ruleId: created.ruleId }); }
const SCOPE = { kind: 'user', key: 'user' };

test('two-step activation: every review/submit/retry pass stays staged with no pin; only a bound explicit user gesture activates once, then idempotent retries never add pins', async () => {
  const f = await fixture();
  try {
    const text = '每次回答技术问题时，先说明关键假设，再给出结论。';
    let calls = 0;
    const seen = [];
    const reviewer = async (input, info) => { calls += 1; seen.push(buildReviewUserSnapshot(input)); return passResult(input, info); };
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.parse('2026-12-20T02:00:00.000Z') });
    let created = await service.createUserRule({ text, scope: SCOPE, userId: 'user-1', requestId: 'safe-create' });
    assert.equal(calls, 1);
    let view = await stagedView(service, created);
    assert.equal(view.activationState, 'passed_staged');
    assert.equal(view.latestReview.status, 'pass');
    assert.equal(created.activated, false, 'model pass is not activation');
    assert.equal(view.presence, 'retrieve');
    assert.equal(view.activePin, null);
    assert.equal(view.pins.filter((p) => p.active).length, 0);
    assert.equal(view.activationBlockers.length, 0);
    assert.equal(view.nextAction, 'activate');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    assert.equal((await f.runtime.m4.read.listPins({ active: true })).length, 0);
    // Repeating submit / retry / explicit review request must not auto-activate.
    const again = await service.submitInitial({ ruleId: view.ruleId, versionId: view.versionId, userId: 'user-1', confirm: true, requestId: 'safe-submit-again' });
    assert.equal(again.activationState, 'passed_staged'); assert.equal(again.activated, false); assert.equal(again.activePin, null);
    const retried = await service.retryReview({ ruleId: view.ruleId, versionId: view.versionId, userId: 'user-1', requestId: 'safe-retry' });
    assert.equal(retried.activationState, 'passed_staged'); assert.equal(retried.activated, false); assert.equal(retried.activePin, null);
    await service.whenIdle();
    assert.equal(calls, 1, 'existing clean pass is reused, not rerolled');
    assert.equal(typeof service.activateIfEligible, 'undefined');
    assert.equal(typeof service._internal.tryActivate, 'undefined');
    // Malformed, unconfirmed, model-attributed, wrongly bound or foreign-user attempts are rejected with zero writes.
    const bad = [
      [{ ...confirmArgs(view), confirm: false }, 'M4_CONFIRMATION_REQUIRED'],
      [{ ...confirmArgs(view), actorKind: 'model' }, 'M4_ACTOR_FORBIDDEN'],
      [{ ...confirmArgs(view), callerKind: 'reviewer' }, 'M4_ACTOR_FORBIDDEN'],
      [{ ...confirmArgs(view), authority: 'model' }, 'M4_ACTOR_FORBIDDEN'],
      [confirmArgs(view, { textHash: 'f'.repeat(64) }), 'M4_HASH_MISMATCH'],
      [confirmArgs(view, { reviewId: 'rv_not_the_pass' }), 'M4_REVIEW_STALE'],
      [confirmArgs(view, { userId: 'user-2' }), 'M4_ACTOR_FORBIDDEN'],
    ];
    for (const [args, code] of bad) {
      await assert.rejects(() => service.confirmActivation(args), (err) => { assert.equal(err.code, code); return true; });
      assert.equal((await service.getRuleView({ ruleId: view.ruleId })).activationState, 'passed_staged');
      assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
      assert.equal((await f.runtime.m4.read.listPins({ active: true })).length, 0);
    }
    await assert.rejects(() => service.confirmActivation(confirmArgs(view, { versionId: 'v_not_current' })), (err) => ['M4_VERSION_CONFLICT', 'M4_NOT_FOUND'].includes(err.code));
    assert.equal((await f.runtime.m4.read.listAudit({ targetId: view.ruleId })).some((row) => row.action === 'rule.activation.confirmed'), false);
    // The one explicit activation gesture: no model call, no new independent review.
    const args = confirmArgs(view, { actorKind: 'user', requestId: 'safe-act-1' });
    const active = await service.confirmActivation(args);
    assert.equal(calls, 1, 'activation confirmation never calls the reviewer');
    assert.equal(active.ruleId, view.ruleId);
    assert.equal(active.versionId, view.versionId);
    assert.equal(active.reviewId, reviewOf(view).reviewId);
    assert.equal(active.activated, true);
    assert.equal(active.alreadyActive, false);
    assert.equal(active.activationState, 'active');
    assert.equal(active.presence, 'always');
    assert.equal(active.activePin.pinSource, 'rule_activation');
    assert.equal(active.activePin.pinClass, 'user');
    assert.equal(active.activePin.active, true);
    assert.equal(active.activationReceipt.alreadyActive, false);
    assert.equal(active.activationReceipt.pinId, active.activePin.pinId);
    assert.equal(active.activationReceipt.presence, 'always');
    let pins = await f.runtime.m4.read.listPins({ memoryId: view.ruleId });
    assert.equal(pins.length, 1); assert.equal(pins[0].active, true);
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 1);
    let audits = await f.runtime.m4.read.listAudit({ targetId: view.ruleId });
    const confirmedAudits = audits.filter((row) => row.action === 'rule.activation.confirmed');
    assert.equal(confirmedAudits.length, 1);
    assert.equal(JSON.stringify(confirmedAudits[0]).includes(text), false, 'activation audit stores identifiers, not raw rule text');
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Any' }).rules.map((r) => ({ id: r.id, versionHash: r.versionHash, text: r.text, presence: r.presence })), [{ id: view.ruleId, versionHash: 'v1-' + ruleTextHash(text), text, presence: 'always' }]);
    provider.close();
    // Repeat with the same and with a fresh request id: both are read-only idempotent success only for the exact binding.
    for (const requestId of ['safe-act-1', 'safe-act-2']) {
      const repeat = await service.confirmActivation({ ...args, requestId });
      assert.equal(repeat.activated, true); assert.equal(repeat.alreadyActive, true); assert.equal(repeat.idempotent, true);
      assert.equal(repeat.activationState, 'active'); assert.equal(repeat.presence, 'always');
      assert.equal(repeat.activationReceipt.alreadyActive, true); assert.equal(repeat.activationReceipt.pinId, active.activePin.pinId);
    }
    assert.equal(calls, 1); assert.equal(seen.length, 1);
    pins = await f.runtime.m4.read.listPins({ memoryId: view.ruleId });
    assert.equal(pins.length, 1); assert.equal(pins.filter((p) => p.active).length, 1, 'repeated confirmation never mints another pin');
    audits = await f.runtime.m4.read.listAudit({ targetId: view.ruleId });
    assert.equal(audits.filter((row) => row.action === 'rule.activation.confirmed').length, 1);
    // The already-active shortcut is not a lax bypass: a mismatched identity must still fail and stay read-only.
    for (const [override, code] of [[{ reviewId: 'rv_other' }, 'M4_REVIEW_STALE'], [{ textHash: 'e'.repeat(64) }, 'M4_HASH_MISMATCH'], [{ userId: 'user-2' }, 'M4_ACTOR_FORBIDDEN'], [{ confirm: false }, 'M4_CONFIRMATION_REQUIRED']]) {
      await assert.rejects(() => service.confirmActivation({ ...args, ...override }), (err) => { assert.equal(err.code, code); return true; });
    }
    assert.equal((await f.runtime.m4.read.listPins({ memoryId: view.ruleId })).length, 1);
    assert.equal((await f.runtime.m4.read.listAudit({ targetId: view.ruleId })).filter((row) => row.action === 'rule.activation.confirmed').length, 1);
  } finally { await f.close(); }
});

test('activation revalidates the effective rule set: a clean pass whose base is stale after another rule activates is rejected; a fresh independent pass is required before the gesture succeeds', async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const reviewedTexts = [];
    const bases = [];
    const reviewer = async (input, info) => { calls += 1; const snap = buildReviewUserSnapshot(input); reviewedTexts.push(snap.rule.reviewedText); bases.push(computeBaseRulesHash(snap.existingEffectiveRules)); return passResult(input, info); };
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.parse('2026-12-20T03:00:00.000Z') });
    const make = async (text, id) => { const c = await service.createUserRule({ text, scope: SCOPE, userId: 'user-1', requestId: 'mk-' + id }); return stagedView(service, c); };
    const textA = '每次回答技术问题时，先说明关键假设。';
    const textB = '每次列出方案时，按表格呈现。';
    const textC = '每次引用他人观点时，注明来源。';
    const a = await make(textA, 'a');
    const aActive = await service.confirmActivation(confirmArgs(a, { requestId: 'act-a' }));
    assert.equal(aActive.activationState, 'active'); assert.equal(aActive.presence, 'always');
    assert.equal(calls, 1);
    const b = await make(textB, 'b');
    assert.equal(b.activationState, 'passed_staged'); assert.equal(b.presence, 'retrieve'); assert.equal(b.activePin, null);
    assert.deepEqual(bases[bases.length - 1], computeBaseRulesHash([{ ruleId: a.ruleId, versionHash: 'v1-' + ruleTextHash(textA), confirmedText: textA, scope: SCOPE }].map((r) => ({ ...r }))));
    const c = await make(textC, 'c');
    assert.equal(c.activationState, 'passed_staged');
    const cActive = await service.confirmActivation(confirmArgs(c, { requestId: 'act-c' }));
    assert.equal(cActive.activationState, 'active'); assert.equal(cActive.presence, 'always');
    assert.equal(calls, 3);
    const bOldReviewId = reviewOf(b).reviewId;
    let bCurrent = await service.getRuleView({ ruleId: b.ruleId });
    assert.ok(bCurrent.activationBlockers.some((x) => x.code === 'M4_REVIEW_STALE'), 'view exposes stale review as a blocker');
    await assert.rejects(() => service.confirmActivation(confirmArgs(bCurrent, { requestId: 'act-b-stale' })), (err) => err.code === 'M4_REVIEW_STALE' && err.details && err.details.reason === 'BASE_RULES_HASH_STALE');
    assert.equal((await service.getRuleView({ ruleId: b.ruleId })).activationState, 'passed_staged');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 2);
    assert.equal((await f.runtime.m4.read.listPins({ memoryId: b.ruleId })).length, 0);
    assert.equal((await f.runtime.m4.read.listAudit({ targetId: b.ruleId })).some((row) => row.action === 'rule.activation.confirmed'), false);
    // The stale pass cannot be reused. Retrying review performs a fresh independent review against the current effective set.
    const retry = await service.retryReview({ ruleId: b.ruleId, versionId: bCurrent.versionId, userId: 'user-1', requestId: 'retry-b' });
    await service.whenIdle();
    assert.equal(retry.activationState, 'passed_staged'); assert.equal(retry.activated, false); assert.equal(retry.activePin, null);
    assert.equal(calls, 4, 'stale pass forced a fresh independent reviewer call');
    assert.equal(reviewedTexts[reviewedTexts.length - 1], textB);
    const bFresh = await service.getRuleView({ ruleId: b.ruleId });
    assert.equal(reviewOf(bFresh).status, 'pass');
    assert.notEqual(reviewOf(bFresh).reviewId, bOldReviewId);
    assert.equal(bFresh.activationState, 'passed_staged'); assert.equal(bFresh.activationBlockers.length, 0);
    assert.equal(bFresh.presence, 'retrieve'); assert.equal(bFresh.activePin, null); assert.equal(calls, 4);
    const bActive = await service.confirmActivation(confirmArgs(bFresh, { requestId: 'act-b-fresh' }));
    assert.equal(bActive.activationState, 'active'); assert.equal(bActive.presence, 'always'); assert.equal(bActive.activePin.pinSource, 'rule_activation');
    assert.equal(calls, 4, 'the explicit gesture reuses the fresh pass without another model call');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 3);
    assert.equal((await f.runtime.m4.read.listPins({ memoryId: b.ruleId })).filter((p) => p.active).length, 1);
    assert.equal((await f.runtime.m4.read.listAudit({ targetId: b.ruleId })).filter((row) => row.action === 'rule.activation.confirmed').length, 1);
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    const delivered = provider({ workspaceKey: 'C:/Work/Any' }).rules;
    assert.deepEqual(delivered.map((r) => r.id).sort(), [a.ruleId, b.ruleId, c.ruleId].sort());
    assert.deepEqual(delivered.map((r) => r.presence), ['always', 'always', 'always']);
    provider.close();
  } finally { await f.close(); }
});

test('an errored review cannot be confirmed; a later clean pass still only stages until the explicit gesture', async () => {
  const f = await fixture();
  try {
    const text = '每次总结会议时，分别列出决定与待办事项。';
    let calls = 0;
    let mode = 'error';
    const reviewer = async (input, info) => { calls += 1; if (mode === 'error') throw new Error('synthetic reviewer outage'); return passResult(input, info); };
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.parse('2026-12-20T04:00:00.000Z') });
    const created = await service.createUserRule({ text, scope: SCOPE, userId: 'user-1', requestId: 'err-create' });
    let view = await stagedView(service, created);
    assert.equal(calls, 1);
    assert.equal(view.activationState, 'pending_review');
    assert.equal(view.latestReview.status, 'error');
    assert.equal(view.presence, 'retrieve'); assert.equal(view.activePin, null);
    await assert.rejects(() => service.confirmActivation({ ...confirmArgs(view), reviewId: view.latestReview.reviewId }), (err) => err.code === 'M4_REVIEW_NOT_PASS');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    assert.equal((await f.runtime.m4.read.listAudit({ targetId: view.ruleId })).some((row) => row.action === 'rule.activation.confirmed'), false);
    mode = 'pass';
    const retried = await service.retryReview({ ruleId: view.ruleId, versionId: view.versionId, userId: 'user-1', requestId: 'err-retry' });
    assert.equal(retried.activationState, 'passed_staged'); assert.equal(retried.activated, false); assert.equal(retried.presence, 'retrieve'); assert.equal(retried.activePin, null);
    await service.whenIdle(); assert.equal(calls, 2);
    view = await service.getRuleView({ ruleId: view.ruleId });
    assert.equal(view.latestReview.status, 'pass');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    assert.equal((await f.runtime.m4.read.listPins({ active: true })).length, 0);
    const active = await service.confirmActivation(confirmArgs(view, { requestId: 'err-act' }));
    assert.equal(active.activationState, 'active'); assert.equal(active.presence, 'always');
    assert.equal(calls, 2);
    assert.equal((await f.runtime.m4.read.listPins({ memoryId: view.ruleId })).filter((p) => p.active).length, 1);
  } finally { await f.close(); }
});
