// M6-2: explicit conservative tokenizer profile. Defaults and injected real counters are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { skillPackPlugin } from '../../../packs/skill/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { DisclosureGate, DisclosureGateError, DISCLOSURE_GATE_SERVICE, disclosureGatePlugin } from '../src/index.js';
import {
  PREFLIGHT_TOKENIZER_ID, PREFLIGHT_CONSERVATIVE_TOKENIZER_ID, RECALL_TOKEN_PROFILES, RECALL_BUDGET_DEFAULTS,
  defaultPreflightTokenizer, conservativePreflightTokenizer, isSignedRefText, normalizeRecallTokenProfile,
  PREFLIGHT_CONSERVATIVE_CALIBRATION, PREFLIGHT_CALIBRATION_GAPS,
} from '../src/context-budget.js';
import { T1_HEADER } from '../src/card-renderer.js';

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m62-tokenizer-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(disclosureGatePlugin, { ...config, provider: undefined }).whenReady();
  return { kernel, disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE), memory: kernel.ctx.get('memoryPack'), index: kernel.ctx.get('indexEngine') };
}
function activeMemory(b, text) { const n = b.memory.capture({ text }); return b.memory.promote({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' }); }
function ctx() { return { sessionId: 'm62-session', turnId: 'turn-1', contextEpoch: 'epoch-1' }; }
function observeUser(b, text) { return b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text, seq: 1 }); }
function dErr(code) { return (error) => error instanceof DisclosureGateError && error.code === code; }
function signedCard(b, query) { activeMemory(b, query + ' zanzibarprotocol m62'); b.index.rebuild(); observeUser(b, query + ' zanzibarprotocol m62'); return b.disclosure.semanticCard(ctx()); }

test('M6-2 conservative preflight model: measured signed-ref sample 17→23≥22, other classes unchanged, uncalibrated metadata frozen', () => {
  const sample = 'Engram disclosure references: v1.<payload>.<sig> v1.<payload2>.<sig>';
  assert.equal(defaultPreflightTokenizer(sample), 17);
  assert.equal(conservativePreflightTokenizer(sample), 23);
  assert.ok(conservativePreflightTokenizer(sample) >= 22, 'rounded coefficient must cover measured real22');
  assert.equal(isSignedRefText(sample), true);
  assert.equal(isSignedRefText('v1.eyJ2IjoxLCJuIjoieCJ9.abcdef_-12'), true);
  for (const [plain, raw] of [['继续', 2], ['The quick brown fox jumps over the lazy dog.', 11], ['关闭 SQLite 句柄后再删除临时目录，避免 Windows 文件锁。', 24], ['Always write a failing test before fixing production code. Use a fresh temp directory.', 22]]) {
    assert.equal(defaultPreflightTokenizer(plain), raw); assert.equal(conservativePreflightTokenizer(plain), raw, 'non-signed class keeps raw estimate'); assert.equal(isSignedRefText(plain), false);
  }
  assert.equal(conservativePreflightTokenizer(''), 0); assert.equal(conservativePreflightTokenizer(null), 0); assert.equal(defaultPreflightTokenizer('x'.repeat(4)), 1);
  assert.equal(conservativePreflightTokenizer('x'.repeat(4)), 1);
  assert.equal(normalizeRecallTokenProfile(undefined), PREFLIGHT_TOKENIZER_ID); assert.equal(normalizeRecallTokenProfile('preflight-conservative-v1'), PREFLIGHT_CONSERVATIVE_TOKENIZER_ID); assert.equal(normalizeRecallTokenProfile('wrong'), null);
  assert.deepEqual(RECALL_TOKEN_PROFILES, { PREFLIGHT: 'preflight-v1', PREFLIGHT_CONSERVATIVE: 'preflight-conservative-v1' });
  assert.equal(Object.isFrozen(RECALL_TOKEN_PROFILES), true); assert.equal(Object.isFrozen(PREFLIGHT_CONSERVATIVE_CALIBRATION), true); assert.equal(Object.isFrozen(PREFLIGHT_CONSERVATIVE_CALIBRATION.evidence), true); assert.equal(Object.isFrozen(PREFLIGHT_CALIBRATION_GAPS), true);
  assert.equal(PREFLIGHT_CONSERVATIVE_CALIBRATION.status, 'uncalibrated'); assert.equal(PREFLIGHT_CONSERVATIVE_CALIBRATION.calibrated, false);
  assert.equal(PREFLIGHT_CONSERVATIVE_CALIBRATION.evidence.realTokens, 22); assert.equal(PREFLIGHT_CONSERVATIVE_CALIBRATION.evidence.preflightTokens, 17); assert.equal(PREFLIGHT_CONSERVATIVE_CALIBRATION.evidence.samples, 1);
  assert.equal(PREFLIGHT_CALIBRATION_GAPS.some((gap) => gap.id === 'preflight.signed-ref-coefficient' && gap.status === 'uncalibrated'), true);
  assert.equal(PREFLIGHT_CALIBRATION_GAPS.every((gap) => Object.isFrozen(gap)), true);
  assert.deepEqual({ ...RECALL_BUDGET_DEFAULTS }, { autoNewPerStep: 300, autoNewPerStepCards: 2, autoNewPerTurn: 800, autoNewPerTurnCards: 6, requestTotalEngram: 900, explicitReadPerTurn: 1600, maxSessions: 128 });
});

test('M6-2 default raw fallback and injected real counter are unchanged; conservative profile is explicit via plugin config', async (t) => {
  const raw = await boot(t, { now: () => 1_800_000_000_000, secret: 'm62-raw-secret' });
  const rawBefore = raw.disclosure.budgetStatus();
  assert.equal(rawBefore.tokenizerId, PREFLIGHT_TOKENIZER_ID); assert.equal(rawBefore.tokenizerProfile, 'preflight-v1'); assert.equal(rawBefore.tokenizerCalibration, null); assert.deepEqual({ ...rawBefore.limits }, RECALL_BUDGET_DEFAULTS);
  const rawCard = signedCard(raw, 'm62 raw default profile');
  assert.equal(rawCard.status, 'ok'); assert.equal(rawCard.tokenizerId, 'preflight-v1'); assert.equal(rawCard.tokenizerProfile, 'preflight-v1'); assert.equal(rawCard.tokens, defaultPreflightTokenizer(rawCard.messages[0].content)); assert.ok(rawCard.tokens > 0 && rawCard.tokens < conservativePreflightTokenizer(rawCard.messages[0].content));
  assert.equal(raw.disclosure.budgetStatus(ctx()).auto.tokensRetained, rawCard.tokens);
  const injected = await boot(t, { now: () => 1_800_000_000_000, secret: 'm62-injected', countTokens: (text) => String(text ?? '').length, tokenizerId: 'test-codepoints' });
  const injectedStatus = injected.disclosure.budgetStatus(); assert.equal(injectedStatus.tokenizerId, 'test-codepoints'); assert.equal(injectedStatus.tokenizerProfile, null); assert.equal(injectedStatus.tokenizerCalibration, null);
  const injectedCard = signedCard(injected, 'm62 injected real counter'); assert.equal(injectedCard.status, 'ok'); assert.equal(injectedCard.tokenizerId, 'test-codepoints'); assert.equal(injectedCard.tokenizerProfile, null); assert.equal(injectedCard.tokens, injectedCard.messages[0].content.length);
  const cons = await boot(t, { now: () => 1_800_000_000_000, secret: 'm62-raw-secret', tokenizerProfile: 'preflight-conservative-v1' });
  const st = cons.disclosure.budgetStatus();
  assert.equal(st.tokenizerId, PREFLIGHT_CONSERVATIVE_TOKENIZER_ID); assert.equal(st.tokenizerProfile, 'preflight-conservative-v1'); assert.equal(st.tokenizerCalibration.calibrated, false); assert.equal(st.tokenizerCalibration.status, 'uncalibrated'); assert.equal(st.tokenizerCalibration.signedRefCoefficient.numerator, 13); assert.equal(st.tokenizerCalibration.signedRefCoefficient.denominator, 10); assert.deepEqual({ ...st.limits }, RECALL_BUDGET_DEFAULTS);
  const consCard = signedCard(cons, 'm62 raw default profile');
  assert.equal(consCard.status, 'ok'); assert.equal(consCard.tokenizerId, 'preflight-conservative-v1'); assert.equal(consCard.tokenizerProfile, 'preflight-conservative-v1'); assert.equal(consCard.tokens, conservativePreflightTokenizer(consCard.messages[0].content)); assert.ok(consCard.tokens > rawCard.tokens);
  assert.equal(cons.disclosure.budgetStatus(ctx()).auto.tokensRetained, consCard.tokens);
});

test('M6-2 signed-ref card budget: raw preflight fits at R while explicit conservative estimate C exceeds the same R limit without charge; C-1 reject and C accept', async (t) => {
  const common = { now: () => 1_800_000_000_000, secret: 'm62-boundary-secret' };
  const probe = await boot(t, common);
  const baseCard = signedCard(probe, 'quokka m62 conservative budget');
  assert.equal(baseCard.status, 'ok');
  const R = baseCard.tokens; const C = conservativePreflightTokenizer(baseCard.messages[0].content);
  assert.equal(R, defaultPreflightTokenizer(baseCard.messages[0].content)); assert.ok(C > R); assert.equal(C, Math.ceil(R * 13 / 10));
  assert.ok(C <= RECALL_BUDGET_DEFAULTS.autoNewPerStep, 'fixture stays within default step cap');
  const rawAtR = await boot(t, { ...common, recallBudget: { autoNewPerStep: R } });
  const rawAllowed = signedCard(rawAtR, 'quokka m62 conservative budget'); assert.equal(rawAllowed.status, 'ok'); assert.equal(rawAllowed.tokens, R);
  const consAtR = await boot(t, { ...common, recallBudget: { autoNewPerStep: R }, tokenizerProfile: 'preflight-conservative-v1' });
  const suppressed = signedCard(consAtR, 'quokka m62 conservative budget');
  assert.equal(suppressed.status, 'suppressed'); assert.equal(suppressed.code, 'DISCLOSURE_BUDGET_EXCEEDED'); assert.equal(suppressed.reason, 'budget_exhausted'); assert.equal(suppressed.tokens, C); assert.equal(suppressed.injected, false); assert.deepEqual(suppressed.messages, []); assert.deepEqual(suppressed.refs, []);
  const after = consAtR.disclosure.budgetStatus(ctx()); assert.equal(after.auto.tokensRetained, 0); assert.equal(after.auto.cardsThisTurn, 0); assert.equal(after.auto.observedMaterials, 0);
  const consAtC = await boot(t, { ...common, recallBudget: { autoNewPerStep: C }, tokenizerProfile: 'preflight-conservative-v1' });
  const accepted = signedCard(consAtC, 'quokka m62 conservative budget'); assert.equal(accepted.status, 'ok'); assert.equal(accepted.tokens, C); assert.equal(consAtC.disclosure.budgetStatus(ctx()).auto.tokensRetained, C);
  const consTight = await boot(t, { ...common, recallBudget: { autoNewPerStep: C - 1 }, tokenizerProfile: 'preflight-conservative-v1' });
  const rejected = signedCard(consTight, 'quokka m62 conservative budget'); assert.equal(rejected.status, 'suppressed'); assert.equal(rejected.tokens, C); assert.equal(consTight.disclosure.budgetStatus(ctx()).auto.tokensRetained, 0);
});

test('M6-2 profile validation fails closed and does not disturb tokenizerId/countTokens pairing; audited read uses explicit profile estimate', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m62-validation-')); t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const switches = { isEnabled: () => true }; const graph = { getNode: () => undefined, listNodes: () => [] }; const index = { search: () => ({ status: 'ok', candidates: [] }) }; const governance = { recordFeedback: () => ({}) };
  const stubs = { switches, graph, index, governance, contentFs: { dataRoot: root }, now: () => 1_800_000_000_000, secret: 'm62-validation-secret' };
  for (const bad of ['conservative', '', 1, null, {}, 'preflight-conservative-v2']) assert.throws(() => new DisclosureGate({ ...stubs, tokenizerProfile: bad }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => new DisclosureGate({ ...stubs, tokenizerProfile: 'preflight-conservative-v1', countTokens: (text) => String(text ?? '').length }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => new DisclosureGate({ ...stubs, tokenizerProfile: 'preflight-conservative-v1', countTokens: 'not-a-function' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => new DisclosureGate({ ...stubs, tokenizerProfile: 'preflight-conservative-v1', tokenizerId: 'forged' }), dErr('DISCLOSURE_INVALID'));
  const injected = new DisclosureGate({ ...stubs, countTokens: (text) => String(text ?? '').length, tokenizerId: 'unchanged-custom' }); assert.equal(injected.budgetStatus().tokenizerId, 'unchanged-custom'); assert.equal(injected.budgetStatus().tokenizerProfile, null);
  // Audited read: raw and conservative share ledger/rules; explicit profile changes only estimate.
  const common = { now: () => 1_800_000_000_000, secret: 'm62-read-secret' };
  const denseQuery = 'm62 audited read dense body v1.eyJ2IjoxfQ.abcdefgh';
  const rawProbe = await boot(t, common); const refCard = signedCard(rawProbe, denseQuery); assert.equal(refCard.status, 'ok');
  const node = rawProbe.disclosure.open({ ref: refCard.refs[0] }); assert.equal(node.tier, 2);
  const rawRead = rawProbe.disclosure.read({ ref: refCard.refs[0], full: true }, ctx());
  assert.match(rawRead.content, /v1\.eyJ2IjoxfQ\.abcdefgh/);
  const rawReadTokens = defaultPreflightTokenizer(rawRead.content) + defaultPreflightTokenizer(rawRead.title ?? '');
  const consReadTokens = conservativePreflightTokenizer(rawRead.content) + conservativePreflightTokenizer(rawRead.title ?? '');
  assert.ok(consReadTokens > rawReadTokens, 'signed-ref read content is estimated higher only under the explicit profile');
  // The first read above already charged the same per-read estimate to explicitRead.tokensThisTurn.
  assert.equal(rawProbe.disclosure.budgetStatus(ctx()).explicitRead.tokensThisTurn, rawReadTokens);
  const consReadGate = await boot(t, { ...common, recallBudget: { explicitReadPerTurn: rawReadTokens }, tokenizerProfile: 'preflight-conservative-v1' });
  const consRefCard = signedCard(consReadGate, denseQuery); assert.equal(consRefCard.status, 'ok');
  assert.throws(() => consReadGate.disclosure.read({ ref: consRefCard.refs[0], full: true }, ctx()), dErr('DISCLOSURE_BUDGET_EXCEEDED'));
  assert.equal(consReadGate.disclosure.budgetStatus(ctx()).explicitRead.tokensThisTurn, 0);
});
