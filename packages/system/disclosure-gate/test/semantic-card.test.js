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
import { SEMANTIC_CARD_VERSION, T1_HEADER } from '../src/card-renderer.js';
import { PREFLIGHT_TOKENIZER_ID, RECALL_BUDGET_DEFAULTS } from '../src/context-budget.js';
import { SEMANTIC_SELECTION_VERSION } from '../src/relevance-selection.js';

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m3b-card-'));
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
  return {
    kernel, root, governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'),
    graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'), index: kernel.ctx.get('indexEngine'),
    disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE),
  };
}

function activeMemory(b, text, extra = {}) {
  const n = b.memory.capture({ text, ...extra });
  return b.memory.promote({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' });
}

function observeUser(b, text, seq) {
  return b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text, seq });
}

function ctx(overrides = {}) {
  return { sessionId: 'semantic-session', turnId: 'turn-1', contextEpoch: 'epoch-1', ...overrides };
}

function counted(text) { return [...String(text ?? '')].length; }
function fixedHundred(text) { return typeof text === 'string' && text.length > 0 ? 100 : 0; }
function dErr(code) { return (error) => error instanceof DisclosureGateError && error.code === code; }

function materialKeys(result) {
  return result.materials.map((item) => [item.materialKind, item.nodeId, item.revision].join('|')).sort();
}

test('semanticCard is a bounded T1 request card built through M3a semanticStep; own methods keep prototype/exports unchanged', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm3b-card-secret' });
  const node = activeMemory(b, 'zanzibar protocol details in memory', { title: 'Secret Manual Title', theme: 'ops' });
  const activeRuleV2 = b.graph.createNode({ id: 'rule:a3:t1-exclusion', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: { title: 'Zanzibar rule trigger', text: 'RULE V2 BODY MUST STAY OUT OF T1', recall: { positions: ['topic-hit'], text: 'zanzibar protocol details in memory' } } });
  b.index.rebuild();
  assert.equal(b.index.searchLexical('zanzibar').some((candidate) => candidate.nodeId === activeRuleV2.id), true, '@2 rule is in the shared index');
  assert.equal(typeof b.disclosure.semanticCard, 'function');
  assert.equal(typeof b.disclosure.budgetStatus, 'function');
  for (const name of ['semanticCard', 'budgetStatus']) {
    const desc = Object.getOwnPropertyDescriptor(b.disclosure, name);
    assert.ok(desc, name + ' is own');
    assert.equal(desc.enumerable, false); assert.equal(desc.writable, false); assert.equal(desc.configurable, false);
  }
  assert.deepEqual(Object.getOwnPropertyNames(DisclosureGate.prototype).sort(), ['constructor', 'status', 'propose', 'open', 'find', 'read', 'feedback'].sort());
  assert.deepEqual({ ...b.disclosure.status() }, { enabled: true, ttlMs: 300000, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });

  const observed = observeUser(b, 'zanzibar protocol details in memory Secret Manual Title ops', 1);
  assert.equal(observed.accepted, true); assert.match(observed.snapshotHash, /^[0-9a-f]{64}$/);
  const before = b.disclosure.budgetStatus(ctx());
  assert.equal(before.auto.tokensRetained, 0); assert.equal(before.auto.cardsThisTurn, 0); assert.equal(before.auto.observedMaterials, 0);
  assert.equal(before.totals.totalTokensSession, 0);

  const card = b.disclosure.semanticCard(ctx());
  assert.equal(card.version, SEMANTIC_CARD_VERSION);
  assert.equal(card.status, 'ok'); assert.equal(card.tier, 1); assert.equal(card.injected, true);
  assert.equal(card.reused, false); assert.equal(card.computed, true);
  assert.match(card.stepId, /^semantic-step:\d+$/); assert.equal(card.snapshotHash, observed.snapshotHash);
  assert.match(card.cardId, /^[0-9a-f]{64}$/);
  assert.equal(card.messages.length, 1); assert.equal(card.messages[0].role, 'user'); assert.equal(card.messages[0].channel, 'source');
  assert.equal(card.messages[0].content, T1_HEADER + ' ' + card.refs[0]);
  assert.equal(card.refs.length, 1);
  for (const forbidden of ['Secret Manual Title', 'zanzibar protocol details', 'memory.fact', node.id]) assert.equal(card.messages[0].content.includes(forbidden), false, forbidden);
  assert.equal(card.materials.length, 1); assert.equal(card.materials[0].nodeId, node.id); assert.equal(card.materials[0].materialKind, 'memory');
  assert.equal(card.materials.some((item) => item.materialKind === 'rule'), false, 'generic semanticCard must exclude @2 rules from T1 refs');
  assert.equal(card.messages[0].content.includes('Zanzibar rule trigger'), false);
  assert.equal(card.messages[0].content.includes(activeRuleV2.id), false);
  assert.equal(card.refs.length, 1);
  assert.equal(card.tokenizerId, PREFLIGHT_TOKENIZER_ID); assert.ok(card.tokens > 0 && card.tokens <= RECALL_BUDGET_DEFAULTS.autoNewPerStep);
  assert.equal(card.code, null); assert.equal(card.reason, null);
  assert.ok(card.candidateCount >= 1, 'semanticCard reports the planned candidate count');
  assert.equal(card.activeCount, 1);
  assert.equal(card.trialCount, 0);
  assert.equal(card.skippedObserved, 0);
  assert.equal(card.skippedTrialObserved, 0);
  assert.equal(card.trialEnabled, false);
  const opened = b.disclosure.open({ ref: card.refs[0] });
  assert.equal(opened.tier, 2);
  const after = b.disclosure.budgetStatus(ctx());
  assert.equal(after.auto.tokensRetained, card.tokens); assert.equal(after.auto.tokensThisTurn, card.tokens);
  assert.equal(after.auto.cardsThisTurn, 1); assert.equal(after.auto.observedMaterials, 1);
  assert.equal(after.totals.autoTokensSession, card.tokens);

  const second = b.disclosure.semanticCard(ctx({ turnId: 'turn-2' }));
  assert.equal(second.status, 'suppressed'); assert.equal(second.reason, 'already_observed'); assert.equal(second.injected, false);
  assert.equal(second.reused, true); assert.equal(second.computed, false);
  assert.notEqual(second.stepId, card.stepId); assert.equal(second.snapshotHash, card.snapshotHash);
  assert.deepEqual(second.messages, []); assert.deepEqual(second.refs, []); assert.equal(second.cardId, null); assert.equal(second.tokens, 0);
  const unchanged = b.disclosure.budgetStatus(ctx({ turnId: 'turn-2' }));
  assert.equal(unchanged.auto.tokensRetained, card.tokens); assert.equal(unchanged.auto.cardsThisTurn, 0);
  assert.equal(unchanged.auto.observedMaterials, 1);
});

test('hard token budget rejects the whole card at the exact boundary and never marks rejected materials observed', async (t) => {
  const config = { now: () => 1_800_000_000_000, secret: 'm3b-exact-secret', countTokens: counted, tokenizerId: 'test-codepoints' };
  const probe = await boot(t, config);
  activeMemory(probe, 'boundarywalrus protocol facts');
  probe.index.rebuild();
  observeUser(probe, 'boundarywalrus protocol facts', 1);
  const measured = probe.disclosure.semanticCard(ctx());
  assert.equal(measured.tier, 1); assert.equal(measured.injected, true);
  const needed = measured.tokens;
  assert.ok(needed > 0);

  const exact = await boot(t, { ...config, recallBudget: { autoNewPerStep: needed } });
  activeMemory(exact, 'boundarywalrus protocol facts');
  exact.index.rebuild();
  observeUser(exact, 'boundarywalrus protocol facts', 1);
  const fits = exact.disclosure.semanticCard(ctx());
  assert.equal(fits.status, 'ok'); assert.equal(fits.injected, true); assert.equal(fits.tokens, needed);
  assert.equal(fits.messages.length, 1); assert.equal(fits.refs.length, 1);

  const short = await boot(t, { ...config, recallBudget: { autoNewPerStep: needed - 1 } });
  activeMemory(short, 'boundarywalrus protocol facts');
  short.index.rebuild();
  observeUser(short, 'boundarywalrus protocol facts', 1);
  const blocked = short.disclosure.semanticCard(ctx());
  assert.equal(blocked.status, 'suppressed'); assert.equal(blocked.reason, 'budget_exhausted');
  assert.equal(blocked.code, 'DISCLOSURE_BUDGET_EXCEEDED'); assert.equal(blocked.injected, false);
  assert.equal(blocked.tier, 0); assert.deepEqual(blocked.messages, []); assert.deepEqual(blocked.refs, []);
  assert.deepEqual(blocked.materials, []); assert.equal(blocked.cardId, null); assert.equal(blocked.tokens, needed);
  const state = short.disclosure.budgetStatus(ctx());
  assert.equal(state.auto.tokensRetained, 0); assert.equal(state.auto.cardsThisTurn, 0);
  assert.equal(state.auto.observedMaterials, 0); assert.equal(state.totals.totalTokensSession, 0);
  assert.equal(state.auto.remainingSessionTokens, RECALL_BUDGET_DEFAULTS.requestTotalEngram);
});

test('unrelated input, no semantics, paused retrieval, missing semanticStep and switch-off stay T0/abstain with zero charge', async (t) => {
  const b = await boot(t);
  const empty = b.disclosure.semanticCard(ctx());
  assert.equal(empty.status, 'abstain'); assert.equal(empty.code, 'SEMANTIC_ABSTAIN'); assert.equal(empty.injected, false);
  assert.deepEqual(empty.messages, []); assert.deepEqual(empty.refs, []); assert.equal(empty.tokens, 0);
  for (const key of ['candidateCount', 'activeCount', 'trialCount', 'skippedObserved', 'skippedTrialObserved', 'trialEnabled']) {
    assert.ok(Object.prototype.hasOwnProperty.call(empty, key), 'semanticCard keeps observable diagnostic field: ' + key);
  }
  assert.equal(empty.candidateCount, 0);
  assert.equal(empty.activeCount, 0);
  assert.equal(b.disclosure.budgetStatus(ctx()).totals.totalTokensSession, 0);

  activeMemory(b, 'zanzibar protocol details in memory');
  b.index.rebuild();
  observeUser(b, 'zzqqxx unmatched gibberish phrase', 1);
  const unrelated = b.disclosure.semanticCard(ctx());
  assert.equal(unrelated.status, 'empty'); assert.equal(unrelated.injected, false); assert.equal(unrelated.tier, 0);
  assert.equal(unrelated.candidateCount, 0);
  assert.equal(unrelated.activeCount, 0);
  assert.deepEqual(unrelated.messages, []); assert.deepEqual(unrelated.refs, []);
  assert.equal(b.disclosure.budgetStatus(ctx()).totals.totalTokensSession, 0);

  b.switches.setEnabled('retrieval.index', false);
  const paused = b.disclosure.semanticCard(ctx());
  assert.equal(paused.status, 'paused'); assert.equal(paused.code, 'INDEX_FEATURE_DISABLED'); assert.equal(paused.injected, false);
  assert.equal(paused.candidateCount, 0);
  assert.equal(paused.activeCount, 0);
  assert.equal(b.disclosure.budgetStatus(ctx()).totals.totalTokensSession, 0);
  b.switches.setEnabled('retrieval.index', true);

  b.switches.setEnabled('retrieval.disclosure', false);
  assert.throws(() => b.disclosure.semanticCard(ctx()), dErr('DISCLOSURE_FEATURE_DISABLED'));
  assert.equal(b.disclosure.budgetStatus(ctx()).enabled, false);
  b.switches.setEnabled('retrieval.disclosure', true);

  const stubs = { switches: { isEnabled: () => true }, graph: { getNode: () => null, listNodes: () => [] }, index: { search: () => ({ status: 'ok', candidates: [] }) }, governance: { recordFeedback: () => ({}) }, contentFs: { dataRoot: 'unused' } };
  const noSemantic = new DisclosureGate(stubs);
  const unavailable = noSemantic.semanticCard(ctx());
  assert.equal(unavailable.status, 'unavailable'); assert.equal(unavailable.code, 'SEMANTIC_FIELD_UNAVAILABLE');
  assert.equal(unavailable.injected, false); assert.deepEqual(unavailable.messages, []); assert.deepEqual(unavailable.refs, []);
  assert.equal(unavailable.candidateCount, 0);
  assert.equal(unavailable.activeCount, 0);
});

test('50 same-card steps inject one automatic card only, even across turn changes; cached plans get fresh refs after TTL in a new epoch', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const b = await boot(t, { now: () => clock.value, secret: 'm3b-fifty-secret', ttlMs: 1000 });
  activeMemory(b, 'fiftyfold walrus protocol');
  b.index.rebuild();
  observeUser(b, 'fiftyfold walrus protocol', 1);
  const session = ctx({ sessionId: 'session-fifty', turnId: 'turn-0' });
  const history = [];
  let first;
  let totalTokens = 0;
  for (let i = 0; i < 50; i += 1) {
    const step = b.disclosure.semanticCard(ctx({ sessionId: session.sessionId, turnId: 'turn-' + i }));
    if (step.injected) {
      history.push(...step.messages);
      totalTokens += step.tokens;
    }
    if (i === 0) { first = step; assert.equal(step.injected, true); continue; }
    assert.equal(step.injected, false, 'step ' + i); assert.equal(step.status, 'suppressed'); assert.equal(step.reason, 'already_observed');
    assert.equal(step.reused, true); assert.equal(step.computed, false); assert.notEqual(step.stepId, first.stepId);
    assert.deepEqual(step.messages, []); assert.deepEqual(step.refs, []);
  }
  assert.equal(history.length, 1);
  assert.equal(totalTokens, first.tokens);
  assert.ok(totalTokens <= RECALL_BUDGET_DEFAULTS.requestTotalEngram);
  assert.equal(history[0].content, first.messages[0].content);
  const audit = b.disclosure.budgetStatus(ctx({ sessionId: session.sessionId, turnId: 'turn-49' }));
  assert.equal(audit.auto.tokensRetained, first.tokens); assert.equal(audit.auto.observedMaterials, 1);
  assert.equal(audit.auto.cardsThisTurn, 0);

  clock.value += 5000;
  const fresh = b.disclosure.semanticCard(ctx({ sessionId: session.sessionId, turnId: 'turn-after', contextEpoch: 'epoch-2' }));
  assert.equal(fresh.injected, true); assert.equal(fresh.reused, true); assert.equal(fresh.computed, false);
  assert.equal(fresh.snapshotHash, first.snapshotHash); assert.notEqual(fresh.refs[0], first.refs[0]);
  assert.equal(b.disclosure.open({ ref: fresh.refs[0] }).tier, 2);
  assert.throws(() => b.disclosure.open({ ref: first.refs[0] }), dErr('DISCLOSURE_REF_EXPIRED'));
  const freshAudit = b.disclosure.budgetStatus(ctx({ sessionId: session.sessionId, turnId: 'turn-after', contextEpoch: 'epoch-2' }));
  assert.equal(freshAudit.auto.tokensRetained, fresh.tokens);
  assert.equal(freshAudit.auto.observedMaterials, 1);
});

test('50 fresh semantic cards across turns stop at the 900-token session hard cap without partial cards', async (t) => {
  const b = await boot(t);
  for (let i = 0; i < 50; i += 1) activeMemory(b, 'capsession' + 'zq' + i + 'needle only');
  b.index.rebuild();
  const sessionId = 'session-cap';
  const history = [];
  let injected = 0;
  let charged = 0;
  let sawSuppressed = false;
  for (let i = 0; i < 50; i += 1) {
    const text = 'capsession' + 'zq' + i + 'needle only';
    observeUser(b, text, i + 1);
    const card = b.disclosure.semanticCard(ctx({ sessionId, turnId: 'cap-turn-' + i, contextEpoch: 'cap-epoch' }));
    if (card.injected) {
      injected += 1; charged += card.tokens; history.push(...card.messages);
      assert.equal(card.status, 'ok'); assert.equal(card.tier, 1);
      assert.ok(card.tokens <= RECALL_BUDGET_DEFAULTS.autoNewPerStep);
      assert.ok(charged <= RECALL_BUDGET_DEFAULTS.requestTotalEngram);
    } else if (card.reason === 'budget_exhausted') {
      sawSuppressed = true;
      assert.equal(card.status, 'suppressed'); assert.equal(card.code, 'DISCLOSURE_BUDGET_EXCEEDED');
      assert.equal(card.injected, false); assert.equal(card.tier, 0);
      assert.deepEqual(card.messages, []); assert.deepEqual(card.refs, []); assert.deepEqual(card.materials, []);
      assert.equal(card.cardId, null);
    } else {
      assert.equal(card.injected, false);
      assert.ok(card.status === 'empty' || (card.status === 'suppressed' && card.reason === 'already_observed'), 'unexpected non-injected card: ' + card.status + '/' + card.reason);
      assert.deepEqual(card.messages, []); assert.deepEqual(card.refs, []);
    }
  }
  assert.ok(injected >= 1, 'at least one card fits'); assert.ok(injected < 50, 'session cap must eventually suppress');
  assert.ok(sawSuppressed, 'the hard cap must be observable');
  assert.equal(history.length, injected);
  assert.ok(charged <= RECALL_BUDGET_DEFAULTS.requestTotalEngram);
  const audit = b.disclosure.budgetStatus(ctx({ sessionId, turnId: 'cap-turn-49', contextEpoch: 'cap-epoch' }));
  assert.equal(audit.auto.tokensRetained, charged);
  assert.ok(audit.auto.tokensRetained <= RECALL_BUDGET_DEFAULTS.requestTotalEngram);
  assert.equal(audit.totals.autoTokensSession, charged);
  assert.ok(audit.auto.remainingSessionTokens >= 0);
});

test('per-turn automatic card limits reset on turnId while retained session tokens still cap the epoch', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm3b-turn-secret', countTokens: fixedHundred, tokenizerId: 'test-fixed', t1MaxRefs: 1 });
  for (let i = 0; i < 11; i += 1) activeMemory(b, 'turncapzq' + i + 'omega' + i);
  b.index.rebuild();
  const sessionId = 'turn-cap-session';
  const turn1 = [];
  for (let i = 0; i < 8; i += 1) {
    observeUser(b, 'turncapzq' + i + 'omega' + i, i + 1);
    const card = b.disclosure.semanticCard(ctx({ sessionId, turnId: 'turn-cap-1', contextEpoch: 'turn-cap-epoch' }));
    turn1.push(card);
  }
  assert.equal(turn1.filter((card) => card.injected).length, 6, 'autoNewPerTurnCards=6; ' + JSON.stringify(turn1.map((card) => ({ s: card.status, r: card.reason, n: card.materials.length }))));
  assert.ok(turn1.slice(6).every((card) => !card.injected && card.reason === 'budget_exhausted'), JSON.stringify(turn1.map((card) => ({ s: card.status, r: card.reason, n: card.materials.length }))));
  let audit = b.disclosure.budgetStatus(ctx({ sessionId, turnId: 'turn-cap-1', contextEpoch: 'turn-cap-epoch' }));
  assert.equal(audit.auto.cardsThisTurn, 6); assert.equal(audit.auto.tokensThisTurn, 600);
  assert.equal(audit.auto.remainingTurnCards, 0); assert.equal(audit.auto.remainingTurnTokens, 200);

  const turn2 = [];
  for (let i = 8; i < 11; i += 1) {
    observeUser(b, 'turncapzq' + i + 'omega' + i, i + 1);
    const card = b.disclosure.semanticCard(ctx({ sessionId, turnId: 'turn-cap-2', contextEpoch: 'turn-cap-epoch' }));
    turn2.push(card);
    if (!card.injected) assert.equal(card.reason, 'budget_exhausted');
  }
  // Turn 2 can add at most three 100-token cards before the retained automatic total reaches
  // requestTotalEngram=900.
  assert.equal(turn2.filter((card) => card.injected).length, 3);
  audit = b.disclosure.budgetStatus(ctx({ sessionId, turnId: 'turn-cap-2', contextEpoch: 'turn-cap-epoch' }));
  assert.equal(audit.auto.cardsThisTurn, 3); assert.equal(audit.auto.tokensThisTurn, 300);
  assert.equal(audit.auto.tokensRetained, 900); assert.equal(audit.auto.remainingSessionTokens, 0);
  assert.equal(audit.totals.totalTokensSession, 900);
});

test('material-level incremental dedupe renders only unseen nodes and cached plan reuse revalidates nodes', async (t) => {
  const b = await boot(t, { t1MaxRefs: 2, now: () => 1_800_000_000_000, secret: 'm3b-dedupe-secret', ttlMs: 500 });
  const a = activeMemory(b, 'dedupeore alphaone topic');
  const c1 = activeMemory(b, 'dedupeore betatwo topic');
  b.index.rebuild();
  observeUser(b, 'dedupeore alphaone betatwo topic', 1);
  const first = b.disclosure.semanticCard(ctx({ sessionId: 'dedupe-session', turnId: 'dedupe-t1' }));
  assert.equal(first.injected, true); assert.equal(first.materials.length, 2);
  const firstKeys = materialKeys(first);
  const d = activeMemory(b, 'dedupeore gammaonly topic');
  b.index.rebuild();
  observeUser(b, 'dedupeore gammaonly topic', 2);
  const second = b.disclosure.semanticCard(ctx({ sessionId: 'dedupe-session', turnId: 'dedupe-t2' }));
  assert.equal(second.injected, true);
  assert.ok(second.materials.some((item) => item.nodeId === d.id), 'new node C must be rendered');
  const secondKeys = materialKeys(second);
  for (const key of secondKeys) assert.equal(firstKeys.includes(key), false, 'already observed material must not repeat: ' + key);
  assert.equal(second.refs.length, second.materials.length);
  assert.equal(second.messages.length, 1);
  assert.equal(new Set(second.refs).size, second.refs.length);
  assert.ok(first.materials.some((item) => item.nodeId === a.id || item.nodeId === c1.id));
});

test('explicit read uses the same token ledger and bucket limits; title is counted; legacy one-arg read stays stateless', async (t) => {
  const b = await boot(t, {
    now: () => 1_800_000_000_000, secret: 'm3b-read-secret', countTokens: fixedHundred, tokenizerId: 'test-fixed',
    recallBudget: { explicitReadPerTurn: 200 },
  });
  const node = activeMemory(b, 'readtokenaudit body text', { title: 'Read Title' });
  b.index.rebuild();
  observeUser(b, 'readtokenaudit body text Read Title', 1);
  const card = b.disclosure.semanticCard(ctx({ sessionId: 'read-session', turnId: 'read-turn' }));
  assert.equal(card.injected, true); assert.equal(card.tokens, 100);
  assert.equal(card.messages[0].content.includes('Read Title'), false);

  const legacy = b.disclosure.read({ ref: card.refs[0], full: true });
  assert.equal(legacy.tier, 3); assert.equal(legacy.content, 'readtokenaudit body text');
  let audit = b.disclosure.budgetStatus(ctx({ sessionId: 'read-session', turnId: 'read-turn' }));
  assert.equal(audit.explicitRead.tokensThisTurn, 0, 'legacy read must not charge');
  assert.equal(audit.totals.autoTokensSession, 100);

  const readCtx = ctx({ sessionId: 'read-session', turnId: 'read-turn' });
  const one = b.disclosure.read({ ref: card.refs[0], full: true }, readCtx);
  assert.equal(one.content, 'readtokenaudit body text'); assert.equal(one.title, 'Read Title');
  audit = b.disclosure.budgetStatus(readCtx);
  assert.equal(audit.explicitRead.tokensThisTurn, 200, 'content 100 + title 100');
  assert.equal(audit.explicitRead.remainingThisTurn, 0);
  assert.equal(audit.totals.autoTokensSession, 100);
  assert.equal(audit.totals.explicitReadTokensSession, 200);
  assert.equal(audit.totals.totalTokensSession, 300);

  assert.throws(() => b.disclosure.read({ ref: card.refs[0], full: true }, readCtx), (error) => {
    assert.ok(error instanceof DisclosureGateError); assert.equal(error.code, 'DISCLOSURE_BUDGET_EXCEEDED');
    assert.equal(error.details.budgetKind, 'tokens'); assert.equal(error.details.budget, 200);
    assert.equal(error.details.used, 200); assert.equal(error.details.needed, 400); assert.equal('content' in error, false);
    return true;
  });
  audit = b.disclosure.budgetStatus(readCtx);
  assert.equal(audit.explicitRead.tokensThisTurn, 200, 'rejected read must not charge');
  assert.throws(() => b.disclosure.read({ ref: card.refs[0], full: true, sessionId: 'model-chosen' }, readCtx), dErr('DISCLOSURE_INVALID'));
  assert.equal(b.disclosure.budgetStatus(readCtx).explicitRead.tokensThisTurn, 200);

  const nextTurn = b.disclosure.read({ ref: card.refs[0], full: true }, ctx({ sessionId: 'read-session', turnId: 'read-turn-2' }));
  assert.equal(nextTurn.content, 'readtokenaudit body text');
  const nextAudit = b.disclosure.budgetStatus(ctx({ sessionId: 'read-session', turnId: 'read-turn-2' }));
  assert.equal(nextAudit.explicitRead.tokensThisTurn, 200);
  assert.equal(nextAudit.totals.explicitReadTokensSession, 400);
  assert.equal(nextAudit.totals.autoTokensSession, 100);
  assert.equal(node.id, card.materials[0].nodeId);
});

test('revision upgrade produces a new card for the same cached plan; the upgraded revision is then already_observed', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm3b-revision-secret' });
  const node = activeMemory(b, 'revisionupgrade walrus protocol');
  b.index.rebuild();
  observeUser(b, 'revisionupgrade walrus protocol', 1);
  const firstContext = ctx({ sessionId: 'revision-session', turnId: 'revision-turn-1' });
  const first = b.disclosure.semanticCard(firstContext);
  assert.equal(first.status, 'ok');
  assert.equal(first.injected, true);
  assert.equal(first.reused, false);
  assert.equal(first.materials.length, 1);
  const firstRevision = first.materials[0].revision;
  assert.equal(firstRevision, node.revision);
  assert.equal(first.materials[0].nodeId, node.id);

  const already = b.disclosure.semanticCard(ctx({ sessionId: 'revision-session', turnId: 'revision-turn-1b' }));
  assert.equal(already.status, 'suppressed');
  assert.equal(already.reason, 'already_observed');
  assert.equal(already.injected, false);
  assert.equal(already.reused, true);
  assert.equal(already.computed, false);

  const current = b.graph.getNode(node.id);
  assert.equal(current.revision, firstRevision);
  const revised = b.graph.reviseNode({
    nodeId: node.id,
    expectedRevision: current.revision,
    data: { ...current.data, text: 'revisionupgrade walrus protocol revised body' },
    actor: 'fixture',
    reason: 'revision-upgrade-probe',
  });
  assert.equal(revised.revision, firstRevision + 1);

  const upgraded = b.disclosure.semanticCard(ctx({ sessionId: 'revision-session', turnId: 'revision-turn-2' }));
  assert.equal(upgraded.status, 'ok');
  assert.equal(upgraded.injected, true);
  assert.equal(upgraded.reused, true, 'M3a plan cache stays reused for the unchanged snapshot hash');
  assert.equal(upgraded.computed, false);
  assert.equal(upgraded.materials[0].nodeId, node.id);
  assert.equal(upgraded.materials[0].revision, firstRevision + 1);
  assert.notEqual(upgraded.cardId, first.cardId, 'card identity includes the material revision');
  assert.equal(upgraded.messages.length, 1);
  assert.equal(b.disclosure.open({ ref: upgraded.refs[0] }).tier, 2);

  const upgradedAgain = b.disclosure.semanticCard(ctx({ sessionId: 'revision-session', turnId: 'revision-turn-3' }));
  assert.equal(upgradedAgain.status, 'suppressed');
  assert.equal(upgradedAgain.reason, 'already_observed');
  assert.equal(upgradedAgain.injected, false);
  const audit = b.disclosure.budgetStatus(ctx({ sessionId: 'revision-session', turnId: 'revision-turn-2' }));
  assert.equal(audit.auto.observedMaterials, 2, 'revision 1 and revision 2 are distinct materials');
  assert.equal(audit.auto.tokensRetained, first.tokens + upgraded.tokens);
});

test('tokenizerId without countTokens fails closed; content plus title token-count overflow is a typed DisclosureGateError without charge', async (t) => {
  const stubs = { switches: { isEnabled: () => true }, graph: { getNode: () => null, listNodes: () => [] }, index: { search: () => ({ status: 'ok', candidates: [] }) }, governance: { recordFeedback: () => ({}) }, contentFs: { dataRoot: 'unused' } };
  assert.throws(() => new DisclosureGate({ ...stubs, tokenizerId: 'claimed-only' }), dErr('DISCLOSURE_INVALID'));
  const paired = new DisclosureGate({ ...stubs, tokenizerId: 'paired-tokenizer', countTokens: () => 0 });
  assert.equal(paired.budgetStatus().tokenizerId, 'paired-tokenizer');
  assert.throws(() => new DisclosureGate({ ...stubs, countTokens: 'nope', tokenizerId: 'paired-tokenizer' }), dErr('DISCLOSURE_INVALID'));

  let mode = 'ok';
  const countTokens = (text) => {
    if (mode === 'overflow') return Number.MAX_SAFE_INTEGER;
    return typeof text === 'string' && text.length > 0 ? 10 : 0;
  };
  const b = await boot(t, { countTokens, tokenizerId: 'overflow-tokenizer', now: () => 1_800_000_000_000, secret: 'm3b-overflow-secret' });
  const node = activeMemory(b, 'overflowtoken audit body', { title: 'Overflow Title' });
  b.index.rebuild();
  observeUser(b, 'overflowtoken audit body Overflow Title', 1);
  const session = ctx({ sessionId: 'overflow-session', turnId: 'overflow-turn' });
  const card = b.disclosure.semanticCard(session);
  assert.equal(card.injected, true);
  assert.equal(card.tokens, 10);
  assert.equal(b.graph.getNode(node.id).data.title, 'Overflow Title');

  mode = 'overflow';
  let thrown = null;
  try { b.disclosure.read({ ref: card.refs[0], full: true }, session); }
  catch (error) { thrown = error; }
  assert.ok(thrown instanceof DisclosureGateError, 'overflow must be a DisclosureGateError, not ' + (thrown && thrown.constructor && thrown.constructor.name));
  assert.equal(thrown.code, 'DISCLOSURE_INVALID');
  assert.equal('content' in thrown, false);
  let audit = b.disclosure.budgetStatus(session);
  assert.equal(audit.explicitRead.tokensThisTurn, 0);
  assert.equal(audit.totals.explicitReadTokensSession, 0);

  mode = 'ok';
  const read = b.disclosure.read({ ref: card.refs[0], full: true }, session);
  assert.equal(read.content, 'overflowtoken audit body');
  assert.equal(read.title, 'Overflow Title');
  audit = b.disclosure.budgetStatus(session);
  assert.equal(audit.explicitRead.tokensThisTurn, 20, 'content 10 + title 10');
  assert.equal(audit.totals.explicitReadTokensSession, 20);
});

test('tokenizer/config failures are typed and fail closed without charge; audit context is strictly validated', async (t) => {
  const stubs = { switches: { isEnabled: () => true }, graph: { getNode: () => null, listNodes: () => [] }, index: { search: () => ({ status: 'ok', candidates: [] }) }, governance: { recordFeedback: () => ({}) }, contentFs: { dataRoot: 'unused' } };
  assert.throws(() => new DisclosureGate({ ...stubs, countTokens: 'nope' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => new DisclosureGate({ ...stubs, tokenizerId: '' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => new DisclosureGate({ ...stubs, recallBudget: { unknown: 1 } }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => new DisclosureGate({ ...stubs, recallBudget: { autoNewPerStep: 0 } }), dErr('DISCLOSURE_INVALID'));

  let mode = 'ok';
  const countTokens = (text) => {
    if (mode === 'throw') throw new Error('tokenizer boom');
    if (mode === 'negative') return -1;
    if (mode === 'fraction') return 1.5;
    return typeof text === 'string' && text.length > 0 ? 10 : 0;
  };
  const b = await boot(t, { countTokens, tokenizerId: 'test-switch', now: () => 1_800_000_000_000, secret: 'm3b-fail-secret' });
  activeMemory(b, 'failclosed walrus memory');
  b.index.rebuild();
  observeUser(b, 'failclosed walrus memory', 1);
  const session = ctx({ sessionId: 'fail-session' });
  const first = b.disclosure.semanticCard(session);
  assert.equal(first.injected, true); assert.equal(first.tokens, 10);
  mode = 'throw';
  const nextEpoch = ctx({ sessionId: 'fail-session', contextEpoch: 'epoch-2' });
  assert.throws(() => b.disclosure.semanticCard(nextEpoch), dErr('DISCLOSURE_INVALID'));
  assert.equal(b.disclosure.budgetStatus(nextEpoch).totals.autoTokensSession, 0);
  assert.throws(() => b.disclosure.read({ ref: first.refs[0], full: true }, session), dErr('DISCLOSURE_INVALID'));
  assert.equal(b.disclosure.budgetStatus(session).explicitRead.tokensThisTurn, 0);
  mode = 'negative';
  assert.throws(() => b.disclosure.semanticCard(nextEpoch), dErr('DISCLOSURE_INVALID'));
  assert.equal(b.disclosure.budgetStatus(nextEpoch).totals.autoTokensSession, 0);
  mode = 'fraction';
  assert.throws(() => b.disclosure.read({ ref: first.refs[0], full: true }, session), dErr('DISCLOSURE_INVALID'));
  assert.equal(b.disclosure.budgetStatus(session).explicitRead.tokensThisTurn, 0);
  for (const bad of [null, {}, { sessionId: '' }, { sessionId: 's', bogus: true }, { sessionId: 's', turnId: '' }, { sessionId: 's', contextEpoch: -1 }]) {
    assert.throws(() => b.disclosure.semanticCard(bad), dErr('DISCLOSURE_INVALID'));
    assert.throws(() => b.disclosure.budgetStatus(bad), dErr('DISCLOSURE_INVALID'));
  }
  assert.equal(b.disclosure.budgetStatus(undefined).sessions, 1);
  assert.equal(b.disclosure.budgetStatus(undefined).tokenizerId, 'test-switch');
  assert.equal(b.disclosure.budgetStatus(undefined).limits.autoNewPerStep, RECALL_BUDGET_DEFAULTS.autoNewPerStep);
});

test('semanticCard exposes M3c multi-channel evidence and focus diagnostics without changing the T1 message or ledger', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm3c-evidence-secret' });
  const node = activeMemory(b, 'multichannel evidence walrus protocol focuswalrus projectx');
  b.index.rebuild();
  observeUser(b, 'multichannel evidence walrus protocol', 1);
  b.index.semanticObserve({
    kind: 'user.message', actorRole: 'user', sourceKind: 'conversation',
    text: 'multichannel evidence walrus protocol', latestToolFocus: 'focuswalrus', project: 'projectx', seq: 2,
  });
  const session = ctx({ sessionId: 'm3c-evidence-session', turnId: 'm3c-evidence-turn' });
  const card = b.disclosure.semanticCard(session);
  assert.equal(card.status, 'ok');
  assert.equal(card.injected, true);
  assert.equal(card.tier, 1);
  assert.equal(card.selectionVersion, SEMANTIC_SELECTION_VERSION);
  assert.deepEqual(card.channels.map((channel) => channel.id), ['lexical.query', 'semantic.query', 'focus.lexical']);
  assert.equal(card.channels[0].status, 'ok');
  assert.equal(card.channels[1].status, 'ok');
  assert.equal(card.channels[2].status, 'ok');
  assert.deepEqual([...card.channels[2].sources], ['latestToolFocus', 'project']);
  assert.equal(card.materials.length, 1);
  assert.equal(card.materials[0].nodeId, node.id);
  assert.ok(card.materials[0].confidence >= 2 / 3);
  const evidence = card.materials[0].evidence;
  assert.deepEqual(evidence.map((entry) => entry.channel), ['lexical.query', 'semantic.query', 'focus.lexical']);
  assert.equal(evidence.every((entry) => Number.isFinite(entry.score) && entry.score >= 0 && entry.score <= 1), true);
  assert.equal(evidence.every((entry) => Number.isSafeInteger(entry.rank) && entry.rank >= 1), true);
  assert.deepEqual([...evidence[2].sources], ['latestToolFocus', 'project']);
  assert.equal(card.messages.length, 1);
  assert.equal(card.messages[0].content, T1_HEADER + ' ' + card.refs[0]);
  for (const forbidden of ['multichannel evidence', 'focuswalrus', 'projectx', node.id, 'semantic.query', 'lexical.query']) {
    assert.equal(card.messages[0].content.includes(forbidden), false, forbidden);
  }
  assert.ok(Array.isArray(card.excluded));
  const audit = b.disclosure.budgetStatus(session);
  assert.equal(audit.auto.observedMaterials, 1);
  assert.equal(audit.auto.cardsThisTurn, 1);
});

test('embedding outage degrades M3c to a conservative lexical-only card instead of pausing the whole request', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm3c-lexical-secret' });
  activeMemory(b, 'lexonlyfallback zzunicorn protocol');
  b.index.rebuild();
  b.switches.setEnabled('retrieval.embedding', false);
  observeUser(b, 'lexonlyfallback zzunicorn protocol', 1);
  const session = ctx({ sessionId: 'm3c-lexical-session', turnId: 'm3c-lexical-turn' });
  const card = b.disclosure.semanticCard(session);
  assert.equal(card.status, 'ok');
  assert.equal(card.injected, true);
  assert.equal(card.channels.find((channel) => channel.id === 'lexical.query').status, 'ok');
  const semanticChannel = card.channels.find((channel) => channel.id === 'semantic.query');
  assert.equal(semanticChannel.status, 'unavailable');
  assert.equal(semanticChannel.code, 'EMBEDDING_DISABLED');
  assert.equal(card.materials.length, 1);
  assert.equal(card.materials[0].confidence, 1, 'lexical-only top hit uses reciprocal rank 1/1');
  assert.deepEqual(card.materials[0].evidence.map((entry) => entry.channel), ['lexical.query']);
  assert.equal(b.disclosure.budgetStatus(session).auto.observedMaterials, 1);
  b.switches.setEnabled('retrieval.embedding', true);
});

test('same normalized content from distinct nodes is deduplicated within the plan and charged once', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm3c-dedupe-secret' });
  activeMemory(b, 'samephrasedupe alpha beta');
  activeMemory(b, 'SamePhraseDupe alpha beta');
  b.index.rebuild();
  observeUser(b, 'samephrasedupe alpha beta', 1);
  const session = ctx({ sessionId: 'm3c-dedupe-session', turnId: 'm3c-dedupe-turn' });
  const card = b.disclosure.semanticCard(session);
  assert.equal(card.status, 'ok');
  assert.equal(card.injected, true);
  assert.equal(card.materials.length, 1);
  const duplicate = card.excluded.find((entry) => entry.reason === 'duplicate_cluster');
  assert.ok(duplicate, 'the lower-ranked normalized duplicate is explained in excluded');
  assert.equal(duplicate.duplicateOf, card.materials[0].nodeId);
  assert.equal(card.refs.length, 1);
  assert.equal(b.disclosure.budgetStatus(session).auto.observedMaterials, 1);
  assert.equal(b.disclosure.budgetStatus(session).auto.cardsThisTurn, 1);
});
