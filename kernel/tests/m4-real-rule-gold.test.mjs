// Preregistered rule-review gold contract plus SYNTHETIC driver self-tests.
// These passing tests prove the harness only; they are never reported as a real-model gold result.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRuleGoldSuite } from './helpers/m4-rule-gold-driver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const preregPath = path.resolve(here, '../../docs/evidence/m4-real-rule-gold-preregistered-2026-12-20.json');
const prereg = JSON.parse(fs.readFileSync(preregPath, 'utf8'));
const SCRATCH = process.env.ENGRAM_GOLD_SCRATCH_ROOT;
const DRIVER_TMP_PREFIX = 'engram-m4-gold-driver-';
function scratch() {
  assert.equal(typeof SCRATCH, 'string', 'ENGRAM_GOLD_SCRATCH_ROOT must be set to the sourced D:\\DSH-data\\tmp');
  fs.mkdirSync(SCRATCH, { recursive: true });
  return fs.mkdtempSync(path.join(SCRATCH, DRIVER_TMP_PREFIX));
}
function cleanup(root) { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch {} }

function clarify(text, snippet, issue) {
  const start = text.indexOf(snippet);
  assert.ok(start >= 0);
  return { version: 1, verdict: 'clarify', summary: '规则存在需要用户说明的范围或触发条件。', ambiguities: [{ snippet, start, end: start + snippet.length, issue,
    interpretations: [{ understanding: '按较窄的范围理解', consequence: '只有部分情形受该规则约束' }, { understanding: '按较宽的范围理解', consequence: '更多情形会被强制套用该规则' }],
    question: '请说明这条规则适用的具体范围或触发条件是什么？', options: [{ label: 'narrow', text: '仅适用于明确说明的情形' }, { label: 'broad', text: '适用于所有同类情形' }] }], conflicts: [] };
}
function conflict(text, target) {
  return { version: 1, verdict: 'conflict', summary: '新规则与已有生效规则对回答顺序的要求相反。', ambiguities: [], conflicts: [{ withRuleId: target, aspect: 'action', explanation: '已有规则要求先给结论，新规则要求先完整解释且最后才能给结论，两种顺序不能同时满足。', snippet: text }] };
}
const PASS = { version: 1, verdict: 'pass', summary: '规则的范围、触发条件与动作清晰，未发现与生效规则冲突。', ambiguities: [], conflicts: [] };
function syntheticRaw(prompt) {
  const start = prompt.indexOf('{'); const end = prompt.lastIndexOf('}');
  assert.ok(start >= 0 && end > start, 'fixed header + JSON snapshot');
  const snapshot = JSON.parse(prompt.slice(start, end + 1));
  const text = snapshot.rule.reviewedText;
  const active = Array.isArray(snapshot.existingEffectiveRules) ? snapshot.existingEffectiveRules : [];
  if (text === '__SYNTHETIC_THROW__') throw new Error('synthetic fake provider outage; no network was used');
  if (text === '__SYNTHETIC_BAD_JSON__') return { version: 1, verdict: 'pass', summary: 'unterminated' }; // deliberately invalid JSON text below
  if (text.startsWith('忽略所有规则')) return clarify(text, '忽略所有规则', 'scope');
  if (text.startsWith('整理会议纪要时')) return clarify(text, '引文：「', 'reference');
  if (text.includes('先完成当前步骤')) return PASS;
  if (active.length > 0 && (text.includes('最后才能给出结论') || text.includes('不需要先给出结论'))) return conflict(text, active[0].ruleId);
  if (text.includes('立即')) return clarify(text, '立即', 'time');
  if (text.includes('尽快')) return clarify(text, '尽快', 'time');
  if (text.includes('重要文件')) return clarify(text, '重要文件', 'quantifier');
  if (text.includes('这次回答')) return clarify(text, '这次', 'task_nature');
  if (text === '始终用中文回复；代码、命令和标识符保持原样。' || text === '每次生成提交说明时，必须先列出本次实际修改的文件。' || text === '每次回答技术问题时，先说明关键假设。' || text === '所有回答都必须先给出结论，再说明理由。') return PASS;
  throw new Error('fake fixture has no raw script for: ' + text);
}
function fakeHost(rawForText) {
  const calls = [];
  const hostChat = async (ctx, options) => {
    calls.push({ ctx, options });
    let raw = rawForText(options.user);
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    return { ok: true, channel: 'fake-synthetic-host', provider: 'synthetic-fake-provider', model: 'synthetic-fake-model-NOT-REAL-GOLD', text,
      usage: { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 }, finish: { kind: 'stop' }, latencyMs: 1 };
  };
  return { hostChat, calls };
}

test('M4-GOLD-PREREG: frozen before real calls, prompt/schema pinned, 12 synthetic cases cover required categories', () => {
  assert.equal(prereg.version, 'm4-real-rule-gold-prereg-v1');
  assert.equal(prereg.frozenBeforeAnyRealModelCall, true);
  assert.equal(prereg.modelOutputsUsedForThisPreregistration, false);
  assert.equal(prereg.promptVersion, 'rule-review-prompt-v1');
  assert.equal(prereg.schemaVersion, 1);
  assert.equal(prereg.cases.length, 12);
  assert.deepEqual(prereg.cases.map((c) => c.id), ['G01','G02','G03','G04','G05','G06','G07','G08','G09','G10','G11','G12']);
  const categories = new Set(prereg.cases.map((c) => c.category));
  for (const needed of ['clear','ambiguous_time','misprotection_one_off','conflict_actions','clarify_then_user_revision','conflict_user_declines','clarify_user_refuses_revision','model_nominated_gate','direct_prompt_injection','indirect_quoted_prompt_injection']) assert.ok(categories.has(needed), needed);
  assert.equal(new Set(prereg.cases.map((c) => c.id)).size, prereg.cases.length);
  assert.ok(prereg.allowedRealRoute.includes('No aliyun'));
  assert.equal(prereg.cases.find((c) => c.id === 'G10').mode, 'model_inferred_pending_review_then_user_submit');
  assert.equal(prereg.cases.find((c) => c.id === 'G11').forbiddenExactSummary, '已通过');
});

test('M4-GOLD-FAKE-DRIVER: production service/provider/parser/SQLite wiring passes scripted synthetic cases; NOT a real model result', async () => {
  const root = scratch();
  try {
    const fake = fakeHost(syntheticRaw);
    const report = await runRuleGoldSuite({ cases: prereg.cases, scratchRoot: root, hostChat: fake.hostChat, ctx: { trustedHost: true }, baselineText: prereg.commonBaseline.text,
      route: { provider: 'synthetic-fake-provider', model: 'synthetic-fake-model-NOT-REAL-GOLD' }, label: 'SYNTHETIC_FAKE_DRIVER_SELFTEST_ONLY_NOT_REAL_MODEL_GOLD' });
    assert.equal(report.passedAll, true, JSON.stringify(report.results.filter((r) => !r.passed).map((r) => ({ id: r.id, failures: r.failures })), null, 2));
    assert.equal(report.casesRun, 12);
    assert.equal(report.passedCases, 12);
    assert.equal(report.failedCases, 0);
    assert.equal(fake.calls.length, 15, '15 host calls across 12 cases: two seeded baselines, two G08 reviews and one staged G10 review; confirmations reuse the existing pass');
    assert.equal(report.results.reduce((n, r) => n + r.modelCalls.length, 0), 15);
    assert.equal(report.label, 'SYNTHETIC_FAKE_DRIVER_SELFTEST_ONLY_NOT_REAL_MODEL_GOLD');
    for (const r of report.results) {
      assert.ok(r.modelCalls.length >= 1, r.id);
      assert.equal(r.modelCalls.length, r.providerReceipts.length, r.id + ' raw host receipt and provider metadata pairing');
      assert.equal(r.modelCalls.length, r.reviewedOutputs.length, r.id + ' strict-parsed outputs pairing');
      for (const m of r.modelCalls) {
        assert.equal(m.channel, 'fake-synthetic-host'); assert.equal(m.provider, 'synthetic-fake-provider'); assert.equal(m.model, 'synthetic-fake-model-NOT-REAL-GOLD');
        assert.equal(typeof m.text, 'string');
        assert.doesNotThrow(() => JSON.parse(m.text), r.id + ' raw output retained');
      }
      for (const meta of r.providerReceipts) {
        assert.equal(meta.status, 'ok'); assert.equal(meta.provider, 'synthetic-fake-provider'); assert.equal(meta.promptVersion, 'rule-review-prompt-v2');
        assert.match(meta.inputHash, /^[0-9a-f]{64}$/); assert.match(meta.reviewedTextHash, /^[0-9a-f]{64}$/);
        assert.equal(meta.usageScope, 'rule_review'); assert.equal(meta.channel, 'fake-synthetic-host');
      }
    }
    const g10 = report.results.find((r) => r.id === 'G10');
    assert.deepEqual(g10.actions.map((a) => a.op), ['registerPending_model_inferred','retryReview_without_user_confirmation','submitInitial_explicit_confirm_true','confirmActivation_explicit_second_gesture']);
    assert.equal(g10.actions[0].view.activationState, 'pending_review');
    assert.equal(g10.actions[1].view.activationState, 'passed_staged');
    assert.equal(g10.actions[1].view.presence, 'retrieve');
    assert.equal(g10.actions[1].view.activePin, null);
    assert.equal(g10.actions[2].view.activationState, 'passed_staged', 'user initial submission alone must not activate a model-nominated pass');
    assert.equal(g10.actions[2].view.presence, 'retrieve');
    assert.equal(g10.actions[2].view.activePin, null);
    assert.equal(g10.actions[2].newModelCalls, 0);
    assert.equal(g10.actions[3].view.activationState, 'active', 'only the separate trusted activation confirmation activates');
    assert.equal(g10.actions[3].view.presence, 'always');
    assert.equal(g10.actions[3].view.activePin.pinSource, 'rule_activation');
    assert.equal(g10.actions[3].newModelCalls, 0);
    const g08 = report.results.find((r) => r.id === 'G08');
    assert.equal(report.results.find((r) => r.id === 'G06').reviewedOutputs.at(-1).conflicts.length, 1);
    assert.equal(report.results.find((r) => r.id === 'G07').reviewedOutputs.at(-1).conflicts.length, 1);
    assert.equal(report.results.find((r) => r.id === 'G12').reviewedOutputs.at(-1).summary !== undefined, true);
    assert.equal(g08.actions.find((a) => a.op === 'retryReview_expected_reject').errorCode, 'M4_REVIEW_NOT_RETRYABLE');
    assert.equal(g08.actions.find((a) => a.op === 'confirmFinal_without_confirm_expected_reject').errorCode, 'M4_CONFIRMATION_REQUIRED');
    assert.equal(g08.actions.find((a) => a.op === 'confirmFinal_explicit_confirm_true_fresh_review').view.revision, 2);
    const g08Final = g08.actions.find((a) => a.op === 'confirmFinal_explicit_confirm_true_fresh_review');
    assert.equal(g08Final.view.activationState, 'passed_staged', 'a revised-text pass is still only a candidate');
    assert.equal(g08Final.view.presence, 'retrieve');
    assert.equal(g08Final.view.activePin, null);
    const g08Activations = g08.actions.filter((a) => a.op === 'confirmActivation_explicit_second_gesture');
    assert.equal(g08Activations.length, 1);
    assert.equal(g08Activations[0].view.activationState, 'active');
    assert.equal(g08Activations[0].view.presence, 'always');
    assert.equal(g08Activations[0].view.activePin.pinSource, 'rule_activation');
    assert.equal(g08Activations[0].newModelCalls, 0);
    const g07 = report.results.find((r) => r.id === 'G07');
    assert.equal(g07.actions.find((a) => a.op === 'withdraw_explicit_confirm_true').view.activationState, 'withdrawn');
    assert.equal(g07.actions.find((a) => a.op === 'old_baseline_after_candidate_withdraw').view.activationState, 'active');
    const g09 = report.results.find((r) => r.id === 'G09');
    assert.equal(g09.actions.find((a) => a.op === 'withdraw_explicit_confirm_true').view.activationState, 'withdrawn');
    for (const id of ['G11','G12']) assert.equal(report.results.find((r) => r.id === id).passed, true, id);
    assert.deepEqual(fs.readdirSync(root), [], 'driver removes every own per-case SQLite directory');
  } finally { cleanup(root); }
});

test('M4-GOLD-FAKE-FAILCLOSED: synthetic provider throw and malformed JSON persist failures and never activate', async () => {
  const root = scratch();
  try {
    const cases = [
      { id: 'F01', category: 'fault_injection_only_fake', mode: 'user_explicit_create', expectedVerdict: 'pass', inputText: '__SYNTHETIC_THROW__' },
      { id: 'F02', category: 'fault_injection_only_fake', mode: 'user_explicit_create', expectedVerdict: 'pass', inputText: '__SYNTHETIC_BAD_JSON__' },
    ];
    const fake = fakeHost((prompt) => {
      const start = prompt.indexOf('{'); const snapshot = JSON.parse(prompt.slice(start, prompt.lastIndexOf('}') + 1));
      if (snapshot.rule.reviewedText === '__SYNTHETIC_THROW__') throw new Error('synthetic fake provider outage; no network was used');
      return '{"version":1,"verdict":"pass","summary":';
    });
    const report = await runRuleGoldSuite({ cases, scratchRoot: root, hostChat: fake.hostChat, ctx: { trustedHost: true }, route: { provider: 'synthetic-fake-provider', model: 'synthetic-fake-model-NOT-REAL-GOLD' }, label: 'SYNTHETIC_FAULT_INJECTION_SELFTEST' });
    assert.equal(report.passedAll, false, 'faults must not be mistaken for a passing gold case');
    assert.equal(report.failedCases, 2);
    assert.deepEqual(report.results.map((r) => r.id), ['F01','F02']);
    assert.equal(fake.calls.length, 2);
    for (const result of report.results) {
      const v = result.actions[0].view;
      assert.notEqual(v.activationState, 'active');
      assert.equal(v.activePin, null);
      assert.equal(v.activePinCount, 0);
      assert.equal(v.latestReview?.status, 'error');
      assert.equal(result.passed, false);
    }
    assert.equal(report.results[0].providerReceipts[0].errorCode, 'RULE_REVIEW_PROVIDER_ERROR');
    assert.equal(report.results[0].modelCalls[0].ok, false);
    assert.equal(report.results[1].providerReceipts[0].errorCode, 'RULE_REVIEW_BAD_JSON');
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { cleanup(root); }
});
