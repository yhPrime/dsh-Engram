// M6-1a: migrated pure Query Planner policy and its opt-in disclosure-gate integration.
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
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { DisclosureGate, DisclosureGateError, DISCLOSURE_GATE_SERVICE, disclosureGatePlugin } from '../src/index.js';
import {
  QUERY_PLANNER_ABSTAIN_CODE, QUERY_PLANNER_PROFILES, QUERY_PLANNER_VERSION,
  extractQueryTerms, isContinuationQuery, isStatusOnlyQuery, normalizeQueryPlannerProfile,
  planQueryForSnapshot,
} from '../src/query-planner.js';

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m6-1a-planner-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  for (const [plugin, options] of [
    [sqliteStorePlugin, { dataRoot: root }], [contentFsPlugin, { dataRoot: root }], [schemaRegistryPlugin], [gamGraphPlugin],
    [writeGatePlugin], [governancePlugin], [featureSwitchHubPlugin], [memoryPackPlugin], [embeddingLocalPlugin], [indexEnginePlugin],
    [disclosureGatePlugin, { ...config, provider: undefined }],
  ]) await kernel.plugin(plugin, options).whenReady();
  return {
    kernel, root, switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'),
    memory: kernel.ctx.get('memoryPack'), index: kernel.ctx.get('indexEngine'),
    disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE),
  };
}

function activeMemory(b, text, extra = {}) {
  const node = b.memory.capture({ text, ...extra });
  return b.memory.promote({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'fixture' });
}

function observeUser(b, text, seq) {
  return b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text, seq });
}

function ctx(overrides = {}) {
  return { sessionId: 'm6-planner-session', turnId: 'turn-1', contextEpoch: 'epoch-1', ...overrides };
}

function dErr(code) { return (error) => error instanceof DisclosureGateError && error.code === code; }

test('query-planner pure policy: status/social glue is rejected, informative focus and continuation fallback stay searchable', () => {
  assert.equal(normalizeQueryPlannerProfile(undefined), 'off');
  assert.equal(normalizeQueryPlannerProfile('off'), 'off');
  assert.equal(normalizeQueryPlannerProfile('v1'), 'v1');
  for (const bad of [null, '', 'on', true, 1, {}]) assert.equal(normalizeQueryPlannerProfile(bad), null);
  for (const status of ['继续', '接着做', '好的！', '谢谢你', '报告', ' ok thanks ', '继续写上次那份报告']) {
    assert.equal(isStatusOnlyQuery(status), true, 'status-only: ' + status);
  }
  for (const topic of ['SQLite 锁问题', '请帮我看看 SQLite 锁', 'zanzibar protocol']) {
    assert.equal(isStatusOnlyQuery(topic), false, 'topic: ' + topic);
  }
  assert.equal(isContinuationQuery('继续'), true);
  assert.equal(isContinuationQuery('接着做'), true);
  assert.equal(isContinuationQuery('好的'), false);
  assert.equal(extractQueryTerms('报告怎么改').length, 0);
  const terms = extractQueryTerms('SQLite 临时目录');
  assert.ok(terms.includes('sqlite'));
  assert.ok(terms.includes('临时'));

  const continuation = planQueryForSnapshot({ queryText: '继续', latestToolFocus: 'zanzibar protocol' });
  assert.equal(continuation.status, 'search');
  assert.equal(continuation.reason, 'continuation-focus-fallback');
  assert.equal(continuation.querySource, 'queryText');
  assert.ok(continuation.totalTermCount > 0);
  assert.equal(continuation.version, QUERY_PLANNER_VERSION);
  assert.equal(continuation.profile, QUERY_PLANNER_PROFILES.V1);
  assert.ok(Object.isFrozen(continuation));

  assert.equal(planQueryForSnapshot({ queryText: '继续' }).status, 'abstain');
  assert.equal(planQueryForSnapshot({ queryText: '继续' }).reason, 'current-work-not-search');
  assert.equal(planQueryForSnapshot({ queryText: '好的', project: 'zanzibar' }).status, 'abstain');
  assert.equal(planQueryForSnapshot({ queryText: '谢谢你', latestToolFocus: 'zanzibar' }).status, 'abstain');
  assert.equal(planQueryForSnapshot({ queryText: '报告' }).reason, 'current-work-not-search');
  assert.equal(planQueryForSnapshot({ queryText: '!!!', latestToolFocus: 'zanzibar protocol' }).reason, 'focus-fallback');
  assert.equal(planQueryForSnapshot({ queryText: '!!!', latestToolFocus: 'zanzibar protocol' }).status, 'search');
  assert.equal(planQueryForSnapshot({ queryText: '!!!' }).reason, 'no-informative-query-terms');
  assert.equal(planQueryForSnapshot({ queryText: '请帮我看看 SQLite 锁表', latestToolFocus: 'otherwork' }).reason, 'informative-query');
  assert.equal(planQueryForSnapshot(null).reason, 'invalid-snapshot');
  assert.equal(planQueryForSnapshot([]).reason, 'invalid-snapshot');

  const input = { queryText: '继续', latestToolFocus: 'zanzibar protocol' };
  assert.deepEqual(planQueryForSnapshot(input), planQueryForSnapshot(input));
  assert.deepEqual(input, { queryText: '继续', latestToolFocus: 'zanzibar protocol' });
});

test('profile defaults to off (M3c unchanged); profile v1 abstains status-only snapshots with zero index calls, budget charge or ledger movement', async (t) => {
  const configBase = { now: () => 1_800_000_000_000, secret: 'm6-1a-planner-secret' };
  const legacy = await boot(t, { ...configBase, queryPlannerProfile: 'off' });
  activeMemory(legacy, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
  legacy.index.rebuild();
  observeUser(legacy, '好的', 1);
  const legacyCard = legacy.disclosure.semanticCard(ctx());
  assert.notEqual(legacyCard.code, QUERY_PLANNER_ABSTAIN_CODE, 'explicit off never uses the planner abstain code');
  assert.equal(String(legacyCard.reason ?? '').startsWith('query-planner:'), false);

  const on = await boot(t, { ...configBase, queryPlannerProfile: 'v1' });
  const node = activeMemory(on, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
  on.index.rebuild();
  observeUser(on, '好的', 1);
  const calls = { search: 0, searchLexical: 0, searchSemantic: 0 };
  for (const name of Object.keys(calls)) {
    const original = on.index[name];
    on.index[name] = function (...args) { calls[name] += 1; return original.apply(this, args); };
  }
  const before = on.disclosure.budgetStatus(ctx());
  const card = on.disclosure.semanticCard(ctx());
  assert.equal(card.status, 'abstain');
  assert.equal(card.code, QUERY_PLANNER_ABSTAIN_CODE);
  assert.equal(card.reason, 'query-planner:current-work-not-search');
  assert.equal(card.tier, 0);
  assert.equal(card.injected, false);
  assert.equal(card.tokens, 0);
  assert.equal(card.cardId, null);
  assert.deepEqual(card.messages, []);
  assert.deepEqual(card.refs, []);
  assert.deepEqual(card.materials, []);
  assert.equal(card.computed, true);
  assert.equal(card.reused, false);
  assert.equal(card.selectionVersion, null);
  assert.deepEqual(calls, { search: 0, searchLexical: 0, searchSemantic: 0 }, 'planner abstains before any search channel runs');
  assert.deepEqual(on.disclosure.budgetStatus(ctx()), before, 'abstention has no ledger or budget side effect');
  assert.ok(node && node.id);

  const again = on.disclosure.semanticCard(ctx({ turnId: 'turn-2' }));
  assert.equal(again.status, 'abstain');
  assert.equal(again.code, QUERY_PLANNER_ABSTAIN_CODE);
  assert.equal(again.reason, 'query-planner:current-work-not-search');
  assert.equal(again.reused, true);
  assert.equal(again.computed, false);
  assert.equal(again.snapshotHash, card.snapshotHash);
  assert.notEqual(again.stepId, card.stepId);
  assert.deepEqual(calls, { search: 0, searchLexical: 0, searchSemantic: 0 }, 'reused abstain plan also runs no search');
  assert.deepEqual(on.disclosure.budgetStatus(ctx()), before, 'reuse still has no ledger movement');
});

test('profile v1 preserves M3a continuation focus fallback/reuse for real cards and remaining behind the existing retrieval.disclosure switch', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm6-1a-continuation-secret', queryPlannerProfile: 'v1' });
  activeMemory(b, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
  b.index.rebuild();
  observeUser(b, 'zanzibar protocol details in memory', 1);
  const first = b.disclosure.semanticCard(ctx());
  assert.equal(first.status, 'ok');
  assert.equal(first.computed, true);
  assert.equal(first.reused, false);
  assert.ok(first.materials.length >= 1);
  assert.equal(first.code, null);

  const continued = observeUser(b, '继续', 2);
  assert.equal(continued.accepted, true);
  assert.equal(continued.continuation, true);
  assert.equal(continued.fallbackUsed, true);
  assert.equal(continued.snapshotHash, first.snapshotHash, 'M3a continuation keeps the same snapshot hash');
  const second = b.disclosure.semanticCard(ctx({ turnId: 'turn-2' }));
  assert.equal(second.status, 'suppressed');
  assert.equal(second.reason, 'already_observed');
  assert.equal(second.reused, true);
  assert.equal(second.computed, false);
  assert.equal(second.snapshotHash, first.snapshotHash);
  assert.notEqual(second.stepId, first.stepId);

  const stubs = {
    switches: { isEnabled: () => true }, graph: { getNode: () => null, listNodes: () => [] },
    index: { search: () => ({ status: 'ok', candidates: [] }) }, governance: { recordFeedback: () => { throw new Error('not used'); } },
    contentFs: { dataRoot: os.tmpdir() }, now: () => 1, secret: 'x',
  };
  assert.throws(() => new DisclosureGate({ ...stubs, queryPlannerProfile: 'on' }), dErr('DISCLOSURE_INVALID'));
  assert.equal(typeof new DisclosureGate({ ...stubs }).semanticCard, 'function');

  b.switches.setEnabled('retrieval.disclosure', false);
  assert.throws(() => b.disclosure.semanticCard(ctx({ turnId: 'turn-3' })), dErr('DISCLOSURE_FEATURE_DISABLED'));
  b.switches.setEnabled('retrieval.disclosure', true);
  const resumed = b.disclosure.semanticCard(ctx({ turnId: 'turn-4' }));
  assert.equal(resumed.status, 'suppressed');
  assert.equal(resumed.reason, 'already_observed');
  assert.equal(resumed.reused, true);
  assert.equal(resumed.computed, false);
});
