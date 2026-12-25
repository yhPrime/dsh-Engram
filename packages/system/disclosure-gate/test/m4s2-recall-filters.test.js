// M4 S2: recall filters for scope/environment/asOf/validity across propose/find/semanticCard/open/read.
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
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { DISCLOSURE_GATE_SERVICE, DisclosureGateError, disclosureGatePlugin } from '../src/index.js';

const T0 = Date.parse('2026-01-15T00:00:00.000Z');
const clock = { now: T0 };
const ctx = (label = 'a') => ({ sessionId: 'm4s2-' + label, turnId: 't', contextEpoch: 'e' });
const dErr = (code) => (error) => error instanceof DisclosureGateError && error.code === code;

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4s2-disclosure-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  for (const [plugin, options] of [
    [sqliteStorePlugin, { dataRoot: root }], [contentFsPlugin, { dataRoot: root }], [schemaRegistryPlugin], [gamGraphPlugin],
    [writeGatePlugin], [governancePlugin], [featureSwitchHubPlugin], [memoryPackPlugin], [experiencePackPlugin],
    [embeddingLocalPlugin, {}], [indexEnginePlugin], [disclosureGatePlugin, { now: () => clock.now, secret: 'm4s2-secret', t1MaxRefs: 10, t1MaxChars: 2000, ttlMs: 10_000_000_000 }],
  ]) await kernel.plugin(plugin, options).whenReady();
  return {
    store: kernel.ctx.get('sqliteStore'), graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'),
    index: kernel.ctx.get('indexEngine'), disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE),
  };
}

function activeMemory(b, text, extra = {}) {
  const made = b.memory.capture({ text, kind: 'fact', scope: 'repo', environment: 'ci', ...extra });
  return b.memory.promote({ nodeId: made.id, expectedRevision: made.revision, reviewer: 'm4s2-fixture' });
}
function nodeIdsFromRefs(refs) {
  return refs.map((token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).n).sort();
}
function nodeIdOfRef(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).n;
}
function proposeIds(b, query, options) {
  const result = b.disclosure.propose({ query, ...options });
  return nodeIdsFromRefs(result.refs || []);
}
function findIds(b, intent, options) {
  const result = b.disclosure.find({ intent, ...options });
  return result.results.filter((item) => item.source !== 'external').map((item) => JSON.parse(Buffer.from(item.ref.split('.')[1], 'base64url').toString('utf8')).n).sort();
}
function cardIds(result) { return result.materials.map((item) => item.nodeId).sort(); }

test('propose/find enforce default-now validity plus scope/environment/asOf; open/read reject expired or malformed windows', async (t) => {
  clock.now = T0;
  const b = await boot(t);
  const window = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-02-01T00:00:00.000Z' };
  const win = activeMemory(b, 'zanzibar protocol blue harbor alpha', { title: 'zanzibar window', theme: 'ops', ...window });
  const nowin = activeMemory(b, 'zanzibar protocol fallback beta', { title: 'zanzibar always', theme: 'ops' });
  const otherScope = activeMemory(b, 'zanzibar protocol other scope gamma', { title: 'zanzibar otheroscope', theme: 'ops', scope: 'other' });
  const otherEnv = activeMemory(b, 'zanzibar protocol prod env delta', { title: 'zanzibar otherenv', theme: 'ops', environment: 'prod' });
  const expired = activeMemory(b, 'zanzibar protocol expired epsilon', { title: 'zanzibar expired', theme: 'ops', validFrom: '2025-12-01T00:00:00.000Z', validUntil: '2026-01-01T00:00:00.000Z' });
  const future = activeMemory(b, 'zanzibar protocol future zeta', { title: 'zanzibar future', theme: 'ops', validFrom: '2026-03-01T00:00:00.000Z', validUntil: '2026-04-01T00:00:00.000Z' });
  const bad = activeMemory(b, 'zanzibar protocol corrupt omega', { title: 'zanzibar corrupt', theme: 'ops' });
  assert.equal(b.index.rebuild().indexed, 7);
  const badRef = b.disclosure.find({ intent: 'zanzibar protocol corrupt omega', scope: 'repo', environment: 'ci' }).results.find((item) => nodeIdOfRef(item.ref) === bad.id)?.ref;
  assert.ok(badRef, 'obtain a valid reference before corrupting the stored window');
  b.store.run('UPDATE gam_node_revisions SET data_json = ? WHERE node_id = ? AND revision = ?', JSON.stringify({ text: 'zanzibar protocol corrupt omega', kind: 'fact', scope: 'repo', environment: 'ci', theme: 'ops', title: 'zanzibar corrupt', validFrom: 'not-a-date' }), bad.id, bad.revision);

  const id = (node) => node.id;
  const base = { scope: 'repo', environment: 'ci' };
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', base), [id(win), id(nowin)].sort(), 'default asOf=clock now; scope/environment exact; expired/future/malformed hidden');
  assert.deepEqual(findIds(b, 'zanzibar protocol', base), [id(win), id(nowin)].sort());
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', {}), [id(win), id(nowin), id(otherScope), id(otherEnv)].sort(), 'no scope/environment override; default now hides expired/future/malformed');
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', { ...base, asOf: '2026-01-01T00:00:00Z' }), [id(win), id(nowin)].sort(), 'validFrom inclusive');
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', { ...base, asOf: '2026-02-01T00:00:00Z' }), [id(nowin)], 'validUntil exclusive');
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', { ...base, asOf: '2025-12-31T23:59:59.999Z' }), [id(expired), id(nowin)].sort(), 'explicit historic asOf evaluates active rows');
  assert.deepEqual(findIds(b, 'zanzibar protocol', { ...base, asOf: '2026-02-01T00:00:00Z' }), [id(nowin)]);
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', { scope: 'other', environment: 'ci' }), [id(otherScope)]);
  assert.deepEqual(proposeIds(b, 'zanzibar protocol', { scope: 'repo', environment: 'prod' }), [id(otherEnv)]);

  const winRef = b.disclosure.find({ intent: 'zanzibar protocol blue harbor alpha', scope: 'repo', environment: 'ci' }).results.find((item) => nodeIdOfRef(item.ref) === win.id)?.ref;
  const alwaysRef = b.disclosure.find({ intent: 'zanzibar protocol fallback beta', scope: 'repo', environment: 'ci' }).results.find((item) => nodeIdOfRef(item.ref) === nowin.id)?.ref;
  assert.ok(winRef && alwaysRef);
  assert.equal(b.disclosure.open(winRef).kind, 'memory');
  assert.equal(b.disclosure.read({ ref: alwaysRef, full: true }).kind, 'memory');
  assert.throws(() => b.disclosure.open(badRef), dErr('DISCLOSURE_REF_REVOKED'), 'malformed window fails closed on open');
  assert.throws(() => b.disclosure.read({ ref: badRef, full: true }), dErr('DISCLOSURE_REF_REVOKED'));

  clock.now = Date.parse('2026-02-01T00:00:00.000Z');
  assert.throws(() => b.disclosure.open(winRef), dErr('DISCLOSURE_REF_REVOKED'), 'open rejects at exclusive validUntil');
  assert.throws(() => b.disclosure.read({ ref: winRef, full: true }), dErr('DISCLOSURE_REF_REVOKED'), 'read rejects at exclusive validUntil');
  assert.equal(b.disclosure.open(alwaysRef).kind, 'memory', 'unbounded node remains readable');
  assert.equal(b.disclosure.read({ ref: alwaysRef, full: true }).kind, 'memory');
  clock.now = T0;
});

test('semanticCard optional scope/environment/asOf passes through planning, post-checks validity, and keys cache per explicit filters', async (t) => {
  clock.now = T0;
  const b = await boot(t);
  const window = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-02-01T00:00:00.000Z' };
  const baseText = 'zanzibar protocol blue harbor alpha fallback beta gamma delta omega';
  const win = activeMemory(b, baseText + ' primary', { title: 'zanzibar protocol', theme: 'ops', ...window });
  const nowin = activeMemory(b, baseText + ' secondary', { title: 'zanzibar protocol', theme: 'ops' });
  const otherScope = activeMemory(b, baseText + ' scoped', { title: 'zanzibar protocol', theme: 'ops', scope: 'other' });
  const otherEnv = activeMemory(b, baseText + ' shipped', { title: 'zanzibar protocol', theme: 'ops', environment: 'prod' });
  const expired = activeMemory(b, baseText + ' past', { title: 'zanzibar protocol', theme: 'ops', validFrom: '2025-12-01T00:00:00.000Z', validUntil: '2026-01-01T00:00:00.000Z' });
  b.index.rebuild();
  b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: baseText + ' primary secondary scoped shipped ops', seq: 1 });
  const id = (node) => node.id;
  const unfiltered = b.disclosure.semanticCard(ctx('unfiltered'));
  assert.equal(unfiltered.status, 'ok', JSON.stringify({ reason: unfiltered.reason, code: unfiltered.code, channels: unfiltered.channels }));
  assert.equal(cardIds(unfiltered).includes(id(expired)), false, 'default semanticCard post-check hides expired active nodes');
  const again = b.disclosure.semanticCard(ctx('again'));
  assert.equal(again.reused, true, 'no-filter semanticCard keeps snapshot-hash cache reuse');
  assert.equal(again.computed, false);
  const scoped = b.disclosure.semanticCard(ctx('scoped'), { scope: 'repo', environment: 'ci' });
  assert.equal(scoped.status, 'ok');
  assert.deepEqual(cardIds(scoped), [id(win), id(nowin)].sort());
  const scoped2 = b.disclosure.semanticCard(ctx('scoped2'), { scope: 'repo', environment: 'ci' });
  assert.equal(scoped2.reused, true, 'same explicit filter plan reuses the filter-keyed cache');
  assert.equal(scoped2.computed, false);
  const atEnd = b.disclosure.semanticCard(ctx('atEnd'), { scope: 'repo', environment: 'ci', asOf: '2026-02-01T00:00:00.000Z' });
  assert.equal(atEnd.status, 'ok');
  assert.deepEqual(cardIds(atEnd), [id(nowin)], 'asOf exclusive validUntil and distinct cache key');
  assert.equal(atEnd.reused, false);
  assert.equal(atEnd.snapshotHash, scoped.snapshotHash, 'filter cache key does not change the semantic snapshot hash');
  const other = b.disclosure.semanticCard(ctx('other'), { scope: 'other', environment: 'ci' });
  assert.equal(other.status, 'ok');
  assert.deepEqual(cardIds(other), [id(otherScope)]);
  const prod = b.disclosure.semanticCard(ctx('prod'), { environment: 'prod' });
  assert.equal(prod.status, 'ok');
  assert.deepEqual(cardIds(prod), [id(otherEnv)]);
  const historic = b.disclosure.semanticCard(ctx('historic'), { scope: 'repo', environment: 'ci', asOf: '2025-12-31T23:59:59.999Z' });
  assert.equal(historic.status, 'ok');
  assert.deepEqual(cardIds(historic), [id(expired), id(nowin)].sort(), 'explicit historic asOf includes then-valid active rows');
  assert.throws(() => b.disclosure.semanticCard(ctx(), { scope: '' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.semanticCard(ctx(), { environment: 7 }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.semanticCard(ctx(), { asOf: 'not-a-date' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.semanticCard(ctx(), { limit: 2 }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.semanticCard(ctx(), null), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.semanticCard(ctx(), []), dErr('DISCLOSURE_INVALID'));
  assert.equal(b.disclosure.semanticCard(ctx('again2')).reused, false, 'no-filter plan is computed again after filter-keyed cache was evicted');
});
