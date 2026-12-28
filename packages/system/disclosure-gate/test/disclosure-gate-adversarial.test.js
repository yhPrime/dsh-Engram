// plan: K5b disclosure-gate adversarial coverage (test-only; no src changes).
// Contract: docs/plans/2026-12-23-k5b-disclosure-gate.md + packages/system/disclosure-gate/README.md.
// Drives the real kernel wiring (sqliteStore, contentFs, schemaRegistry, gamGraph, writeGate,
// governance, featureSwitches, memory/experience/skill packs, embeddingLocal, indexEngine)
// and asserts T0 zero injection, T1 fixed-budget token-only source message, T2 exact metadata,
// T3 explicit content/budgets/sections/files, signed-reference lifetime/tamper/cross-secret/
// revocation, switch guards, feedback -> governance, getter first-read snapshots, remounts and
// zero accumulation. [REGRESSION] tests lock the confirmed red-team gaps fixed in the working
// tree: fenced code headings, feedback state/pack revalidation, index-disabled paused shapes,
// oversized T1 token skip, canonical base64url signatures, safe skill file paths, strict
// propose limit, empty T3 title omission and T2/T3 all-manifest re-verification. Observations
// that are not contract violations are reported to the lead, not asserted as failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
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
import {
  DisclosureGate, DisclosureGateError, DISCLOSURE_DEFAULTS, DISCLOSURE_SWITCHES,
  DISCLOSURE_SUPPORTED_TYPES, DISCLOSURE_GATE_SERVICE, disclosureGatePlugin,
  registerDisclosureDefinition,
} from '../src/index.js';

const T1_HEADER = 'Engram retrieval references are available. Open one only if useful:';
const TOKEN_RE = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const SKILL_BODY = 'Intro line here.\n\n## First required\nFIRST-HARD-CONTENT.\n\n## Optional extras <!-- engram:optional -->\nOPTIONAL-ONLY-CONTENT.\n\n## Final required\nFINAL-HARD-CONTENT.\n\n### Sub heading\nSUB-TEXT-INSIDE-FINAL.';
const COUNTED_TABLES = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox', 'governance_sources',
  'governance_evidence', 'governance_reviews', 'governance_feedback', 'write_commands',
  'engram_index_docs', 'engram_index_fts'];

const dErr = (code) => (error) => error instanceof DisclosureGateError && error.code === code;
const codeIs = (code) => (error) => Boolean(error) && error.code === code;
const charCount = (value) => [...value].length;
const sortedKeys = (value) => Object.keys(value).sort();
function decodeRef(token) {
  const parts = token.split('.');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}
function signPayload(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return 'v1.' + body + '.' + createHmac('sha256', secret).update(body).digest('base64url');
}
function snapshot(store) {
  const tables = store.all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((row) => row.name);
  const counts = {};
  for (const table of COUNTED_TABLES) counts[table] = store.get('SELECT COUNT(*) AS n FROM ' + table).n;
  return { tables, counts };
}

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k5b-adv-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const handles = {};
  handles.sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root }); await handles.sqlite.whenReady();
  handles.contentFs = kernel.plugin(contentFsPlugin, { dataRoot: root }); await handles.contentFs.whenReady();
  handles.schemas = kernel.plugin(schemaRegistryPlugin); await handles.schemas.whenReady();
  handles.graph = kernel.plugin(gamGraphPlugin); await handles.graph.whenReady();
  handles.writeGate = kernel.plugin(writeGatePlugin); await handles.writeGate.whenReady();
  handles.governance = kernel.plugin(governancePlugin); await handles.governance.whenReady();
  handles.switches = kernel.plugin(featureSwitchHubPlugin); await handles.switches.whenReady();
  handles.memory = kernel.plugin(memoryPackPlugin); await handles.memory.whenReady();
  handles.experience = kernel.plugin(experiencePackPlugin); await handles.experience.whenReady();
  handles.skill = kernel.plugin(skillPackPlugin); await handles.skill.whenReady();
  handles.embedding = kernel.plugin(embeddingLocalPlugin, config.provider === undefined ? {} : { provider: config.provider }); await handles.embedding.whenReady();
  handles.index = kernel.plugin(indexEnginePlugin); await handles.index.whenReady();
  handles.disclosure = kernel.plugin(disclosureGatePlugin, { ...config, provider: undefined }); await handles.disclosure.whenReady();
  return {
    kernel, root, handles,
    store: kernel.ctx.get('sqliteStore'), writeGate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'),
    experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), embedding: kernel.ctx.get('embeddingLocal'),
    index: kernel.ctx.get('indexEngine'), disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE),
  };
}

function activeMemory(b, textValue, extra = {}) {
  const n = b.memory.capture({ text: textValue, ...extra });
  return b.memory.promote({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' });
}
function activeExperience(b, textValue, extra = {}) {
  const n = b.experience.capture({ text: textValue, ...extra });
  let current = b.writeGate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = b.writeGate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function activeSkill(b, draft) {
  const n = b.skill.draft(draft);
  return b.skill.activate({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' });
}
// Get a T2-issued ref for a specific node through explicit find (robust against ranking).
function refFor(b, nodeId, intent) {
  const found = b.disclosure.find({ intent, limit: 10 });
  assert.equal(found.status, 'ok', 'find must be ok for ' + intent);
  const hit = found.results.find((item) => decodeRef(item.ref).n === nodeId);
  assert.ok(hit, 'find must return a ref for node ' + nodeId + ' via ' + intent);
  return hit.ref;
}

// ---------------------------------------------------------------------------------------------
// Surface, options and switch guard
// ---------------------------------------------------------------------------------------------

test('K5b runtime surface: frozen defaults/types/switch, plugin wiring and idempotent switch registration', async (t) => {
  assert.deepEqual({ ...DISCLOSURE_DEFAULTS }, { ttlMs: 300000, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });
  assert.ok(Object.isFrozen(DISCLOSURE_DEFAULTS));
  assert.deepEqual([...DISCLOSURE_SUPPORTED_TYPES], ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive']);
  assert.ok(Object.isFrozen(DISCLOSURE_SUPPORTED_TYPES));
  assert.equal(DISCLOSURE_SWITCHES.length, 2);
  const entry = DISCLOSURE_SWITCHES.find((item) => item.id === 'retrieval.disclosure');
  const diagnosticsEntry = DISCLOSURE_SWITCHES.find((item) => item.id === 'diagnostics.injection');
  assert.deepEqual({ id: entry.id, title: entry.title, owner: entry.owner, group: entry.group, default: entry.default, effect: { ...entry.effect } }, {
    id: 'retrieval.disclosure', title: '披露闸门（T0-T3）', owner: 'disclosure-gate', group: '检索与披露/披露', default: true,
    effect: { frontend: 'controls.retrieval.disclosure', backend: 'disclosure-gate.enabled' },
  });
  assert.deepEqual({ id: diagnosticsEntry.id, title: diagnosticsEntry.title, owner: diagnosticsEntry.owner, group: diagnosticsEntry.group, default: diagnosticsEntry.default, effect: { ...diagnosticsEntry.effect } }, {
    id: 'diagnostics.injection', title: '注入链路诊断日志', owner: 'disclosure-gate', group: '检索与披露/诊断', default: false,
    effect: { frontend: 'controls.diagnostics.injection', backend: 'disclosure-gate.diagnostics.injection' },
  });
  assert.ok(Object.isFrozen(DISCLOSURE_SWITCHES) && Object.isFrozen(entry) && Object.isFrozen(entry.effect) && Object.isFrozen(diagnosticsEntry) && Object.isFrozen(diagnosticsEntry.effect));
  assert.throws(() => { entry.owner = 'other'; }, TypeError);
  assert.equal(DISCLOSURE_GATE_SERVICE, 'disclosureGate');
  assert.equal(disclosureGatePlugin.name, 'disclosure-gate');
  assert.deepEqual(disclosureGatePlugin.inject, ['featureSwitches', 'gamGraph', 'indexEngine', 'governance', 'contentFs', 'sqliteStore']);
  assert.equal(typeof registerDisclosureDefinition, 'function');

  const b = await boot(t);
  assert.deepEqual(Object.getOwnPropertyNames(DisclosureGate.prototype).sort(), ['constructor', 'status', 'propose', 'open', 'find', 'read', 'feedback'].sort(), 'a3 keeps the frozen six-method prototype surface');
  for (const name of ['resolveRuleRecall', 'ruleRecallAudit', 'ruleRecallStatus']) {
    const desc = Object.getOwnPropertyDescriptor(b.disclosure, name);
    assert.ok(desc, name + ' is an additive own property');
    assert.equal(desc.enumerable, false); assert.equal(desc.writable, false); assert.equal(desc.configurable, false);
    assert.equal(Object.hasOwn(DisclosureGate.prototype, name), false, name + ' is not added to the six-method prototype contract');
  }
  const a3Status = b.disclosure.ruleRecallStatus({ sessionId: 'a3-adversarial-surface', turnId: 'turn-0', contextEpoch: 'epoch-0' });
  assert.equal(a3Status.policyVersion, 'rule-semantic-recall-v1');
  assert.equal(a3Status.enabled, false, 'without a mounted rule.pack the new channel reports disabled/fail-closed');
  assert.equal(a3Status.injected, false);
  assert.equal(Object.isFrozen(a3Status), true);
  assert.deepEqual(Object.keys(b.disclosure.status()).sort(), ['enabled', 't1MaxChars', 't1MaxRefs', 't3MaxChars', 'ttlMs']);
  assert.equal(b.kernel.switches.size, 30);
  const live = b.switches.snapshot().find((item) => item.id === 'retrieval.disclosure');
  assert.ok(live, 'retrieval.disclosure must be registered in the hub manifest');
  assert.equal(live.owner, 'disclosure-gate');
  assert.equal(live.default, true);
  assert.equal(live.enabled, true);
  assert.deepEqual(live.effect, { frontend: 'controls.retrieval.disclosure', backend: 'disclosure-gate.enabled' });
  assert.deepEqual([...live.dependsOn], []);
  const status = b.disclosure.status();
  assert.deepEqual({ ...status }, { enabled: true, ttlMs: 300000, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });
  assert.ok(Object.isFrozen(status));
  for (let i = 0; i < 3; i += 1) registerDisclosureDefinition(b.switches);
  assert.equal(b.switches.snapshot().filter((item) => item.id === 'retrieval.disclosure').length, 1);
  assert.equal(b.kernel.switches.size, 30);
  b.switches.setEnabled('retrieval.disclosure', false);
  registerDisclosureDefinition(b.switches);
  assert.equal(b.switches.snapshot().find((item) => item.id === 'retrieval.disclosure').enabled, false, 're-registration keeps the override');
  assert.equal(b.disclosure.status().enabled, false);
  b.switches.setEnabled('retrieval.disclosure', true);
});

test('constructor validates every collaborator and exact ttl/budget bounds; status reports the configured overrides', () => {
  const switches = { isEnabled: () => true };
  const graph = { getNode: () => null, listNodes: () => [] };
  const index = { search: () => ({ status: 'ok', candidates: [] }) };
  const governance = { recordFeedback: () => { throw new Error('not used'); } };
  const contentFs = { dataRoot: os.tmpdir() };
  const good = { switches, graph, index, governance, contentFs, now: () => 1, secret: 'x' };
  const invalid = (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_INVALID';
  for (const key of ['switches', 'graph', 'index', 'governance', 'contentFs']) {
    const args = { ...good }; delete args[key];
    assert.throws(() => new DisclosureGate(args), invalid, 'missing ' + key);
  }
  const replacements = [
    ['switches', { isEnabled: 'yes' }], ['graph', { getNode() {} }], ['graph', { listNodes() {} }],
    ['index', { search: 1 }], ['governance', { recordFeedback: 1 }], ['contentFs', { dataRoot: 7 }],
    ['now', null], ['now', 5], ['secret', ''], ['secret', Buffer.alloc(0)], ['secret', null], ['secret', 42],
    ['ttlMs', 0], ['ttlMs', -1], ['ttlMs', 1.5], ['ttlMs', NaN], ['ttlMs', '100'],
    ['t1MaxRefs', 0], ['t1MaxRefs', 11], ['t1MaxRefs', 1.5], ['t1MaxChars', 0], ['t1MaxChars', 2001],
    ['t3MaxChars', 0], ['t3MaxChars', 200001],
  ];
  for (const [key, value] of replacements) {
    assert.throws(() => new DisclosureGate({ ...good, [key]: value }), invalid, key + '=' + String(value));
  }
  for (const [key, value] of [['ttlMs', 1], ['t1MaxRefs', 1], ['t1MaxRefs', 10], ['t1MaxChars', 1], ['t1MaxChars', 2000], ['t3MaxChars', 1], ['t3MaxChars', 200000]]) {
    const gate = new DisclosureGate({ ...good, [key]: value });
    assert.equal(gate.status()[key], value, key + ' boundary accepted and reported');
  }
  assert.doesNotThrow(() => new DisclosureGate({ ...good, secret: Buffer.from('buffer-secret') }));
  const custom = new DisclosureGate({ ...good, ttlMs: 1234, t1MaxRefs: 7, t1MaxChars: 321, t3MaxChars: 4321 });
  assert.deepEqual({ ...custom.status() }, { enabled: true, ttlMs: 1234, t1MaxRefs: 7, t1MaxChars: 321, t3MaxChars: 4321 });
  assert.notEqual(custom.status(), custom.status(), 'status returns a fresh snapshot');
  const a = new DisclosureGate(good); const b = new DisclosureGate(good);
  assert.notEqual(a, b);
});

test('disclosure switch off: status stays readable, every other public method refuses before input validation, nothing is written, re-enable restores the same ref', async (t) => {
  const b = await boot(t, { now: () => 5_000_000, secret: 'switch-secret', ttlMs: 60_000 });
  const node = activeMemory(b, 'switchguardkeyword', { theme: 'sw' });
  b.index.rebuild();
  const token = b.disclosure.propose('switchguardkeyword').refs[0];
  const before = snapshot(b.store);
  b.switches.setEnabled('retrieval.disclosure', false);
  const status = b.disclosure.status();
  assert.equal(status.enabled, false);
  assert.deepEqual({ ...status }, { enabled: false, ttlMs: 60000, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });
  const calls = [
    ['propose', () => b.disclosure.propose('switchguardkeyword')],
    ['propose-invalid', () => b.disclosure.propose(null)],
    ['open', () => b.disclosure.open({ ref: token })],
    ['open-invalid', () => b.disclosure.open(123)],
    ['find', () => b.disclosure.find('switchguardkeyword')],
    ['find-invalid', () => b.disclosure.find(null)],
    ['read', () => b.disclosure.read({ ref: token, full: true })],
    ['read-invalid', () => b.disclosure.read({ bogus: true })],
    ['feedback', () => b.disclosure.feedback({ ref: token, outcome: 'helped' })],
    ['feedback-invalid', () => b.disclosure.feedback(null)],
  ];
  for (const [label, fn] of calls) {
    let error;
    try { fn(); } catch (e) { error = e; }
    assert.ok(error instanceof DisclosureGateError, label + ' must throw DisclosureGateError');
    assert.equal(error.code, 'DISCLOSURE_FEATURE_DISABLED', label);
  }
  assert.deepEqual(snapshot(b.store), before, 'no switch-off call may write');
  b.switches.setEnabled('retrieval.disclosure', true);
  assert.equal(b.disclosure.open({ ref: token }).tier, 2);
  assert.equal(b.disclosure.read({ ref: token, full: true }).content, 'switchguardkeyword');
  assert.equal(b.disclosure.propose('switchguardkeyword').tier, 1);
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 0);
});

// ---------------------------------------------------------------------------------------------
// T0 / T1
// ---------------------------------------------------------------------------------------------

test('T0 zero injection on no hit and paused: empty messages/refs, no system prompt, paused never falls back to lexical', async (t) => {
  const b = await boot(t);
  activeMemory(b, 't0pausedlexicalmarker', { title: 'T0 Hidden Title', theme: 't0hidden' });
  b.index.rebuild();
  const empty = b.disclosure.propose('totallyunknownterminfoobarbaz');
  assert.equal(empty.tier, 0); assert.equal(empty.injected, false); assert.equal(empty.status, 'empty');
  assert.deepEqual(empty.messages, []); assert.deepEqual(empty.refs, []);
  assert.deepEqual(sortedKeys(empty), ['injected', 'messages', 'refs', 'status', 'tier']);
  assert.equal('systemPrompt' in empty, false);
  const emptyJson = JSON.stringify(empty);
  for (const forbidden of ['T0 Hidden Title', 't0pausedlexicalmarker', 't0hidden', 'system']) assert.equal(emptyJson.includes(forbidden), false, forbidden);
  b.switches.setEnabled('retrieval.embedding', false);
  const lexical = b.index.searchLexical('t0pausedlexicalmarker');
  assert.ok(lexical.length >= 1, 'fixture must be lexically matchable so the paused path proves no fallback');
  const paused = b.disclosure.propose('t0pausedlexicalmarker');
  assert.equal(paused.tier, 0); assert.equal(paused.injected, false); assert.equal(paused.status, 'paused');
  assert.equal(paused.code, 'EMBEDDING_DISABLED');
  assert.equal(typeof paused.reason, 'string'); assert.ok(paused.reason.length > 0);
  assert.deepEqual(paused.messages, []); assert.deepEqual(paused.refs, []);
  assert.deepEqual(sortedKeys(paused), ['code', 'injected', 'messages', 'reason', 'refs', 'status', 'tier']);
  assert.equal(JSON.stringify(paused).includes('t0pausedlexicalmarker'), false);
  assert.equal(JSON.stringify(paused).includes('t0hidden'), false);
  b.switches.setEnabled('retrieval.embedding', true);
  assert.equal(b.disclosure.propose('t0pausedlexicalmarker').tier, 1);
});

test('T1 is exactly one fixed prompt plus signed tokens for all three kinds: no title/slug/name/summary/body/score/type/nodeId plaintext, not a system message', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'sharedsignal zxmemo HIDDEN-MEMORY-BODY', { title: 'HIDDEN-MEMORY-TITLE', theme: 'HIDDEN-THEME', tags: ['HIDDEN-MTAG'] });
  const exp = activeExperience(b, 'sharedsignal zxexp HIDDEN-EXPERIENCE-BODY', { title: 'HIDDEN-EXPERIENCE-TITLE', conditions: ['HIDDEN-COND'], tags: ['HIDDEN-ETAG'] });
  const sk = activeSkill(b, { name: 'sharedsignal HIDDEN-SKILL-NAME', description: 'HIDDEN-SKILL-DESC sharedsignal', whenToUse: 'HIDDEN-WHEN', tags: ['HIDDEN-STAG'], body: 'sharedsignal\n\n## HIDDEN-SECTION\nHIDDEN-SKILL-BODY', scripts: [{ path: 'scripts/hidden.mjs', content: 'HIDDEN-SCRIPT' }] });
  b.index.rebuild();
  const result = b.disclosure.propose('sharedsignal');
  assert.equal(result.tier, 1); assert.equal(result.injected, true);
  assert.deepEqual(sortedKeys(result), ['injected', 'messages', 'refs', 'tier']);
  assert.equal('systemPrompt' in result, false);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.messages) && Object.isFrozen(result.refs));
  assert.equal(result.messages.length, 1);
  const message = result.messages[0];
  assert.ok(Object.isFrozen(message));
  assert.deepEqual(sortedKeys(message), ['channel', 'content', 'role']);
  assert.equal(message.role, 'user'); assert.notEqual(message.role, 'system'); assert.equal(message.channel, 'source');
  assert.equal(result.refs.length, 3, 'all three kinds must be reachable through the shared query');
  assert.equal(message.content, T1_HEADER + ' ' + result.refs.join(' '));
  assert.ok(charCount(message.content) <= DISCLOSURE_DEFAULTS.t1MaxChars);
  for (const token of result.refs) {
    assert.match(token, TOKEN_RE);
    const payload = decodeRef(token);
    assert.deepEqual(Object.keys(payload).sort(), ['e', 'n', 'v']);
    assert.equal(payload.v, 1); assert.equal(typeof payload.n, 'string'); assert.equal(Number.isSafeInteger(payload.e), true);
  }
  assert.deepEqual(result.refs.map((token) => decodeRef(token).n).sort(), [mem.id, exp.id, sk.id].sort());
  const text = JSON.stringify(result);
  for (const forbidden of ['HIDDEN-MEMORY-BODY', 'HIDDEN-MEMORY-TITLE', 'HIDDEN-THEME', 'HIDDEN-MTAG', 'HIDDEN-EXPERIENCE-BODY',
    'HIDDEN-EXPERIENCE-TITLE', 'HIDDEN-COND', 'HIDDEN-ETAG', 'HIDDEN-SKILL-NAME', 'HIDDEN-SKILL-DESC', 'HIDDEN-WHEN',
    'HIDDEN-STAG', 'HIDDEN-SECTION', 'HIDDEN-SKILL-BODY', 'HIDDEN-SCRIPT', 'memory.fact', 'experience.lesson',
    'skill.entry', 'semantic', 'lexical', 'score']) assert.equal(text.includes(forbidden), false, forbidden);
  for (const id of [mem.id, exp.id, sk.id]) assert.equal(message.content.includes(id), false, 'plaintext node id must not appear in T1');
  for (const token of result.refs) assert.equal(message.content.includes(token), true);
});

test('T1 budgets are exact: t1MaxChars lets the first token fit at equality and returns T0 at one less; t1MaxRefs caps refs and clamps limit', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const config = { now: () => clock.value, secret: 'budget-secret', ttlMs: 1000 };
  const probe = await boot(t, config);
  activeMemory(probe, 'exactbudget uniqueword', { theme: 'b' });
  probe.index.rebuild();
  const one = probe.disclosure.propose({ query: 'exactbudget uniqueword', limit: 1 });
  assert.equal(one.tier, 1); assert.equal(one.refs.length, 1);
  const needed = charCount(one.messages[0].content);
  assert.equal(needed, charCount(T1_HEADER) + 1 + charCount(one.refs[0]));

  const exact = await boot(t, { ...config, t1MaxChars: needed });
  activeMemory(exact, 'exactbudget uniqueword', { theme: 'b' });
  exact.index.rebuild();
  const fits = exact.disclosure.propose({ query: 'exactbudget uniqueword', limit: 1 });
  assert.equal(fits.tier, 1); assert.equal(fits.refs.length, 1);
  assert.equal(charCount(fits.messages[0].content), needed);

  const short = await boot(t, { ...config, t1MaxChars: needed - 1 });
  activeMemory(short, 'exactbudget uniqueword', { theme: 'b' });
  short.index.rebuild();
  const blocked = short.disclosure.propose({ query: 'exactbudget uniqueword', limit: 1 });
  assert.equal(blocked.tier, 0); assert.equal(blocked.injected, false); assert.equal(blocked.status, 'empty');
  assert.deepEqual(blocked.messages, []); assert.deepEqual(blocked.refs, []);

  const many = await boot(t, { ...config, t1MaxRefs: 2, t1MaxChars: 2000 });
  for (const suffix of ['zxone', 'zxtwo', 'zxthree', 'zxfour']) activeMemory(many, 'sharedbudgetterm ' + suffix, { theme: 'many' });
  many.index.rebuild();
  const two = many.disclosure.propose({ query: 'sharedbudgetterm', limit: 5 });
  assert.equal(two.tier, 1); assert.equal(two.refs.length, 2, 't1MaxRefs caps the ref count even when limit asks for more');
  assert.equal(two.messages[0].content, T1_HEADER + ' ' + two.refs.join(' '));
  assert.equal(charCount(two.messages[0].content) <= 2000, true);
  const limited = many.disclosure.propose({ query: 'sharedbudgetterm', limit: 1 });
  assert.equal(limited.refs.length, 1, 'a smaller limit is honored');
  const defaulted = many.disclosure.propose('sharedbudgetterm');
  assert.equal(defaulted.refs.length, 2);
  assert.equal(new Set(two.refs).size, 2, 'distinct candidates yield distinct tokens');
});

// ---------------------------------------------------------------------------------------------
// T2 open / find
// ---------------------------------------------------------------------------------------------

test('T2 open memory metadata is exactly {kind,theme,count,title,summary}: one-line bounded text excerpts, no stored title/tags/body, state untouched', async (t) => {
  const b = await boot(t);
  const m1 = activeMemory(b, 'armadillotoken', { title: 'MEM-TITLE-A', theme: 'ops', tags: ['memtag'] });
  activeMemory(b, 'butterflytoken', { title: 'MEM-TITLE-B', theme: 'ops' });
  b.memory.capture({ text: 'crocodiletoken', title: 'CAND-TITLE', theme: 'ops' });
  activeMemory(b, 'dromedarytoken', { title: 'OTHER-TITLE', theme: 'other' });
  activeMemory(b, 'elephanttoken');
  const retired = activeMemory(b, 'flamingotoken', { title: 'RET-TITLE', theme: 'ops' });
  b.memory.retire({ nodeId: retired.id, expectedRevision: retired.revision });
  b.index.rebuild();
  const before = snapshot(b.store);
  const token = refFor(b, m1.id, 'armadillotoken');
  const opened = b.disclosure.open({ ref: token });
  assert.deepEqual(sortedKeys(opened), ['expiresAt', 'kind', 'metadata', 'ref', 'state', 'tier']);
  assert.equal(opened.tier, 2); assert.equal(opened.kind, 'memory'); assert.equal(opened.ref, token); assert.equal(opened.state, 'active');
  assert.equal(Number.isNaN(Date.parse(opened.expiresAt)), false);
  assert.deepEqual(opened.metadata, { kind: 'memory', theme: 'ops', count: 2, title: 'armadillotoken', summary: 'armadillotoken' });
  assert.deepEqual(sortedKeys(opened.metadata), ['count', 'kind', 'summary', 'theme', 'title']);
  const text = JSON.stringify(opened);
  for (const forbidden of ['MEM-TITLE-A', 'memtag', 'CAND-TITLE', 'RET-TITLE', 'OTHER-TITLE', 'dromedarytoken']) {
    assert.equal(text.includes(forbidden), false, forbidden);
  }
  assert.equal(text.includes(m1.id), false);
  const viaString = b.disclosure.open(token);
  assert.deepEqual(viaString, opened, 'open(token) and open({ref}) are equivalent');
  const plainToken = refFor(b, b.graph.listNodes({ typeId: 'memory.fact' }).find((node) => node.data.text === 'elephanttoken').id, 'elephanttoken');
  assert.deepEqual(b.disclosure.open({ ref: plainToken }).metadata, { kind: 'memory', theme: null, count: 1, title: 'elephanttoken', summary: 'elephanttoken' });
  assert.deepEqual(snapshot(b.store), before, 'open must not mutate state or accumulate rows');
  assert.equal(b.memory.get(m1.id).state, 'active');
  assert.equal(b.memory.get(m1.id).revision, m1.revision);
});

test('T2 open experience metadata is exactly conditions/tags (missing -> []), detached copies, no title/text/theme', async (t) => {
  const b = await boot(t);
  const exp = activeExperience(b, 'hedgehogtoken', { title: 'EXP-SECRET-TITLE', theme: 'EXP-SECRET-THEME', conditions: ['windows', 'node'], tags: ['debug', 'ci'] });
  const bare = activeExperience(b, 'iguanatoken', { title: 'BARE-EXP-TITLE' });
  b.index.rebuild();
  const before = snapshot(b.store);
  const token = refFor(b, exp.id, 'hedgehogtoken');
  const opened = b.disclosure.open({ ref: token });
  assert.equal(opened.tier, 2); assert.equal(opened.kind, 'experience');
  assert.deepEqual(opened.metadata, { kind: 'experience', conditions: ['windows', 'node'], tags: ['debug', 'ci'] });
  assert.deepEqual(sortedKeys(opened.metadata), ['conditions', 'kind', 'tags']);
  const text = JSON.stringify(opened);
  for (const forbidden of ['EXP-SECRET-TITLE', 'EXP-SECRET-THEME', 'hedgehogtoken', 'windows node']) assert.equal(text.includes(forbidden), false, forbidden);
  opened.metadata.conditions.push('MUTATED');
  opened.metadata.tags.push('MUTATED');
  assert.deepEqual(b.disclosure.open({ ref: token }).metadata.conditions, ['windows', 'node']);
  assert.deepEqual(b.disclosure.open({ ref: token }).metadata.tags, ['debug', 'ci']);
  const bareToken = refFor(b, bare.id, 'iguanatoken');
  assert.deepEqual(b.disclosure.open({ ref: bareToken }).metadata, { kind: 'experience', conditions: [], tags: [] });
  assert.deepEqual(snapshot(b.store), before);
});

test('T2 open skill metadata: name/description/sections {id,title,required}/resources {path} only; H2 headings after frontmatter, explicit optional marker, body hidden', async (t) => {
  const b = await boot(t);
  const sk = activeSkill(b, { name: 'Skilliontoucan', description: 'Toucan skill description.', whenToUse: 'HIDDEN-WHEN-TO-USE', tags: ['HIDDEN-SKILL-TAG'], body: SKILL_BODY, scripts: [{ path: 'scripts/check.mjs', content: 'SCRIPT-HIDDEN-CONTENT' }, { path: 'scripts/helper.txt', content: 'HELPER-HIDDEN-CONTENT' }] });
  b.index.rebuild();
  const before = snapshot(b.store);
  const token = refFor(b, sk.id, 'Skilliontoucan');
  const opened = b.disclosure.open({ ref: token });
  assert.equal(opened.tier, 2); assert.equal(opened.kind, 'skill');
  assert.deepEqual(sortedKeys(opened.metadata), ['description', 'kind', 'name', 'resources', 'sections']);
  assert.equal(opened.metadata.name, 'Skilliontoucan');
  assert.equal(opened.metadata.description, 'Toucan skill description.');
  assert.deepEqual(opened.metadata.resources, [{ path: 'scripts/check.mjs' }, { path: 'scripts/helper.txt' }]);
  for (const resource of opened.metadata.resources) assert.deepEqual(sortedKeys(resource), ['path']);
  assert.deepEqual(opened.metadata.sections.map((section) => ({ title: section.title, required: section.required })), [
    { title: 'Introduction', required: true },
    { title: 'First required', required: true },
    { title: 'Optional extras', required: false },
    { title: 'Final required', required: true },
  ]);
  for (const section of opened.metadata.sections) assert.deepEqual(sortedKeys(section), ['id', 'required', 'title']);
  assert.equal(new Set(opened.metadata.sections.map((section) => section.id)).size, 4);
  assert.ok(opened.metadata.sections.every((section) => typeof section.id === 'string' && section.id.length > 0));
  const text = JSON.stringify(opened);
  for (const forbidden of ['Intro line here', 'FIRST-HARD-CONTENT', 'OPTIONAL-ONLY-CONTENT', 'FINAL-HARD-CONTENT',
    'SUB-TEXT-INSIDE-FINAL', 'HIDDEN-WHEN-TO-USE', 'HIDDEN-SKILL-TAG', 'SCRIPT-HIDDEN-CONTENT', 'HELPER-HIDDEN-CONTENT',
    'engram:optional', 'whenToUse', 'sha256', 'revHash']) assert.equal(text.includes(forbidden), false, forbidden);
  assert.equal(text.includes('Sub heading'), false, 'H3 is not a section');
  assert.deepEqual(snapshot(b.store), before, 'open must not rewrite content or state');
  const plain = activeSkill(b, { name: 'Skillplainparrot', description: 'Parrot skill.', body: 'Parrot body with no headings.' });
  b.index.rebuild();
  const plainToken = refFor(b, plain.id, 'Skillplainparrot');
  assert.deepEqual(b.disclosure.open({ ref: plainToken }).metadata.sections, [{ id: 'body', title: 'Body', required: true }]);
  assert.deepEqual(b.disclosure.open({ ref: plainToken }).metadata.resources, []);
});

test('find is explicit T2 only: ok results carry ref+expiresAt+kind+metadata incl bounded memory excerpts, but no stored title/body; no-hit empty, paused empty and never T1-injects', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'jaguatoken explicit', { title: 'JAGUAR-TITLE', theme: 'findtheme' });
  const exp = activeExperience(b, 'jaguatoken explicit', { conditions: ['ci'], tags: ['find'] });
  const sk = activeSkill(b, { name: 'Skillionjaguar', description: 'Jaguar skill.', body: 'jaguatoken body\n\n## Sec\nHIDDEN-FIND-BODY' });
  b.index.rebuild();
  const found = b.disclosure.find({ intent: 'jaguatoken', limit: 2 });
  assert.equal(found.tier, 2); assert.equal(found.status, 'ok');
  assert.deepEqual(sortedKeys(found), ['results', 'status', 'tier']);
  assert.equal(found.results.length, 2);
  for (const item of found.results) {
    assert.deepEqual(sortedKeys(item), ['expiresAt', 'kind', 'metadata', 'ref', 'state']);
    assert.equal(item.state, 'active');
    assert.match(item.ref, TOKEN_RE);
    assert.equal(Number.isNaN(Date.parse(item.expiresAt)), false);
    assert.equal(item.metadata.kind, item.kind);
    assert.ok(Object.isFrozen(item));
  }
  assert.equal('messages' in found, false); assert.equal('refs' in found, false); assert.equal('injected' in found, false);
  const text = JSON.stringify(found);
  for (const forbidden of ['JAGUAR-TITLE', 'HIDDEN-FIND-BODY']) assert.equal(text.includes(forbidden), false, forbidden);
  const jaguarMemory = found.results.find((item) => item.kind === 'memory');
  assert.ok(jaguarMemory, 'the memory result is present');
  assert.equal(jaguarMemory.metadata.title, 'jaguatoken explicit', 'title is the bounded excerpt of stored text');
  assert.equal(jaguarMemory.metadata.summary, 'jaguatoken explicit', 'summary is the bounded excerpt of stored text');
  for (const item of found.results) if (item.kind !== 'memory') assert.equal(JSON.stringify(item).includes('jaguatoken explicit'), false, item.kind + ' must not expose the memory excerpt');
  for (const item of found.results) assert.equal('typeId' in item, false, 'find results hold metadata only, never a typeId/body field');
  const first = found.results[0];
  assert.deepEqual(b.disclosure.open({ ref: first.ref }).metadata, first.metadata);
  const none = b.disclosure.find('nothingmatchesthisatallxxq');
  assert.equal(none.tier, 2); assert.equal(none.status, 'ok'); assert.deepEqual(none.results, []);
  assert.deepEqual(sortedKeys(none), ['results', 'status', 'tier']);
  b.switches.setEnabled('retrieval.embedding', false);
  const paused = b.disclosure.find('jaguatoken');
  assert.equal(paused.tier, 2); assert.equal(paused.status, 'paused');
  assert.equal(paused.code, 'EMBEDDING_DISABLED'); assert.equal(typeof paused.reason, 'string');
  assert.deepEqual(paused.results, []);
  assert.deepEqual(sortedKeys(paused), ['code', 'reason', 'results', 'status', 'tier']);
  assert.equal('messages' in paused, false);
  const p1 = b.disclosure.propose('jaguatoken');
  assert.equal(p1.tier, 0); assert.equal(p1.status, 'paused'); assert.deepEqual(p1.messages, []); assert.deepEqual(p1.refs, []);
  b.switches.setEnabled('retrieval.embedding', true);
  const all = b.disclosure.find('jaguatoken');
  assert.equal(all.status, 'ok');
  assert.deepEqual([...new Set(all.results.map((item) => item.kind))].sort(), ['experience', 'memory', 'skill']);
  for (const bad of [undefined, null, '', '   ', {}, { intent: '' }, ['jaguatoken'], 42]) {
    assert.throws(() => b.disclosure.find(bad), dErr('DISCLOSURE_INVALID'), 'find input ' + String(bad));
  }
  void mem; void exp; void sk;
});

test('propose/find forward indexSearchOptions through to index.search and surface index validation for bad options', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'optforward memoryfacttoken', { theme: 'opt', tags: ['opttag'] });
  const exp = activeExperience(b, 'optforward experiencefacttoken', { conditions: ['x'], tags: ['opttag'] });
  b.index.rebuild();
  const onlyExp = b.disclosure.propose({ query: 'optforward', typeIds: ['experience.lesson'] });
  assert.equal(onlyExp.tier, 1); assert.equal(onlyExp.refs.length, 1);
  assert.equal(decodeRef(onlyExp.refs[0]).n, exp.id);
  const foundMem = b.disclosure.find({ intent: 'optforward', typeIds: ['memory.fact'] });
  assert.equal(foundMem.results.length, 1);
  assert.equal(foundMem.results[0].kind, 'memory');
  assert.equal(decodeRef(foundMem.results[0].ref).n, mem.id);
  assert.deepEqual(b.disclosure.find({ intent: 'optforward', tags: ['missing-tag-xyz'] }).results, []);
  assert.deepEqual(b.disclosure.find({ intent: 'optforward', states: ['candidate'] }).results, []);
  assert.throws(() => b.disclosure.propose({ query: 'optforward', typeIds: 'not-an-array' }), codeIs('INDEX_INVALID'));
  for (const badLimit of [0, -1, 1.5, '1', NaN]) assert.throws(() => b.disclosure.propose({ query: 'optforward', limit: badLimit }), dErr('DISCLOSURE_INVALID'), 'propose limit ' + String(badLimit));
  assert.throws(() => b.disclosure.find({ intent: 'optforward', limit: 0 }), codeIs('INDEX_INVALID'));
  assert.throws(() => b.disclosure.find({ intent: 'optforward', bogus: 1 }), codeIs('INDEX_INVALID'));
  assert.equal(b.disclosure.propose({ query: 'optforward', limit: 100 }).refs.length, 2, 'a valid large limit is clamped to t1MaxRefs, not rejected');
});

// ---------------------------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------------------------

test('signed refs expire exactly at now >= expiresAt for open/read/feedback and find-issued refs; custom ttlMs honored', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const b = await boot(t, { now: () => clock.value, ttlMs: 1000, secret: 'ttl-secret' });
  const node = activeMemory(b, 'ttlkeywordtoken');
  b.index.rebuild();
  const token = b.disclosure.propose('ttlkeywordtoken').refs[0];
  const opened = b.disclosure.open({ ref: token });
  assert.equal(opened.expiresAt, new Date(1_800_000_001_000).toISOString());
  assert.equal(decodeRef(token).e, 1_800_000_001_000);
  const found = b.disclosure.find('ttlkeywordtoken');
  const findToken = found.results[0].ref;
  assert.equal(found.results[0].expiresAt, opened.expiresAt);
  clock.value = 1_800_000_000_999;
  assert.equal(b.disclosure.open({ ref: token }).tier, 2);
  assert.equal(b.disclosure.read({ ref: token, full: true }).content, 'ttlkeywordtoken');
  assert.equal(b.disclosure.feedback({ ref: token, outcome: 'neutral' }).outcome, 'neutral');
  clock.value = 1_800_000_001_000;
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_REF_EXPIRED'));
  assert.throws(() => b.disclosure.open(token), dErr('DISCLOSURE_REF_EXPIRED'));
  assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_REF_EXPIRED'));
  assert.throws(() => b.disclosure.feedback({ ref: token, outcome: 'helped' }), dErr('DISCLOSURE_REF_EXPIRED'));
  assert.throws(() => b.disclosure.open({ ref: findToken }), dErr('DISCLOSURE_REF_EXPIRED'));
  assert.throws(() => b.disclosure.feedback({ ref: findToken, outcome: 'helped' }), dErr('DISCLOSURE_REF_EXPIRED'));
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 1, 'expired feedback calls must not write');
});

test('tampered or forged references fail closed: bad signature, bad format, bad payload shape, missing target; rejected calls write nothing', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const secret = 'tamper-secret';
  const b = await boot(t, { now: () => clock.value, secret, ttlMs: 60_000 });
  const node = activeMemory(b, 'tamperkeyword');
  b.index.rebuild();
  const token = b.disclosure.propose('tamperkeyword').refs[0];
  const before = snapshot(b.store);
  const [prefix, payload, sig] = token.split('.');
  const flip = (textValue, index) => textValue.slice(0, index) + (textValue[index] === 'A' ? 'B' : 'A') + textValue.slice(index + 1);
  const raw = (body) => 'v1.' + Buffer.from(body, 'utf8').toString('base64url') + '.' + createHmac('sha256', secret).update(Buffer.from(body, 'utf8').toString('base64url')).digest('base64url');
  const badTokens = {
    'payload-flipped': [prefix, flip(payload, 5), sig].join('.'),
    'signature-flipped': [prefix, payload, flip(sig, 3)].join('.'),
    'wrong-prefix': ['v0', payload, sig].join('.'),
    'extra-segment': token + '.extra',
    'missing-signature': prefix + '.' + payload,
    'truncated': token.slice(0, -5),
    'empty': '',
    'garbage': 'not-a-ref',
    'invalid-base64-payload': 'v1.!!!.' + sig,
  };
  for (const [label, bad] of Object.entries(badTokens)) {
    let error;
    try { b.disclosure.open(bad); } catch (e) { error = e; }
    assert.ok(error instanceof DisclosureGateError, label + ' must throw DisclosureGateError');
    assert.equal(error.code, 'DISCLOSURE_REF_INVALID', label);
    assert.throws(() => b.disclosure.read({ ref: bad, full: true }), dErr('DISCLOSURE_REF_INVALID'), 'read ' + label);
    assert.throws(() => b.disclosure.feedback({ ref: bad, outcome: 'helped' }), dErr('DISCLOSURE_REF_INVALID'), 'feedback ' + label);
  }
  const future = clock.value + 60_000;
  const forged = {
    'wrong-version': signPayload({ v: 2, n: node.id, e: future }, secret),
    'non-string-node': signPayload({ v: 1, n: 123, e: future }, secret),
    'string-expiry': signPayload({ v: 1, n: node.id, e: '1800000060000' }, secret),
    'array-payload': raw(JSON.stringify([1, 2, 3])),
    'not-json-payload': raw('not json'),
  };
  for (const [label, bad] of Object.entries(forged)) assert.throws(() => b.disclosure.open(bad), dErr('DISCLOSURE_REF_INVALID'), label);
  assert.throws(() => b.disclosure.open(signPayload({ v: 1, n: 'no-such-node', e: future }, secret)), dErr('DISCLOSURE_REF_INVALID'), 'signed missing node');
  assert.throws(() => b.disclosure.open(signPayload({ v: 1, n: node.id, e: clock.value }, secret)), dErr('DISCLOSURE_REF_EXPIRED'), 'signed already-expired');
  assert.deepEqual(snapshot(b.store), before, 'rejected references must not write');
  assert.equal(b.disclosure.open({ ref: token }).tier, 2, 'the genuine token still works');
});

test('references are bound to the HMAC secret: cross-secret tokens are rejected, a same-secret instance interoperates, the secret never leaks', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const a = await boot(t, { now: () => clock.value, secret: 'secret-a' });
  activeMemory(a, 'crosssecretalpha'); a.index.rebuild();
  const tokenA = a.disclosure.propose('crosssecretalpha').refs[0];
  assert.equal(a.disclosure.open({ ref: tokenA }).tier, 2);
  const b = await boot(t, { now: () => clock.value, secret: 'secret-b' });
  activeMemory(b, 'crosssecretbeta'); b.index.rebuild();
  const tokenB = b.disclosure.propose('crosssecretbeta').refs[0];
  assert.equal(b.disclosure.open(tokenB).tier, 2);
  assert.throws(() => b.disclosure.open(tokenA), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => b.disclosure.read({ ref: tokenA, full: true }), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => b.disclosure.feedback({ ref: tokenA, outcome: 'helped' }), dErr('DISCLOSURE_REF_INVALID'));
  assert.equal(b.governance.listFeedback({}).length, 0);
  assert.throws(() => a.disclosure.open(tokenB), dErr('DISCLOSURE_REF_INVALID'));
  const deps = { switches: a.switches, graph: a.graph, index: a.index, governance: a.governance, contentFs: { dataRoot: a.root }, now: () => clock.value };
  const otherSecret = new DisclosureGate({ ...deps, secret: 'secret-c' });
  assert.throws(() => otherSecret.open(tokenA), dErr('DISCLOSURE_REF_INVALID'));
  const sameSecret = new DisclosureGate({ ...deps, secret: 'secret-a' });
  assert.equal(sameSecret.open(tokenA).tier, 2, 'HMAC references interoperate for an explicitly shared secret');
  assert.equal(JSON.stringify(a.disclosure.status()).includes('secret-a'), false);
  assert.equal(JSON.stringify(a.disclosure.propose('crosssecretalpha')).includes('secret-a'), false);
});

test('node state changes revoke refs immediately: retire, stale, deprecate reject open/read with REF_REVOKED and drop out of propose/find', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'kangarootoken');
  const exp = activeExperience(b, 'lemurtoken', { conditions: ['x'] });
  const skNode = activeSkill(b, { name: 'Skillrevokemarmot', description: 'Revoke skill.', body: 'marmotbody\n\n## Hard\nHARD' });
  b.index.rebuild();
  const memToken = refFor(b, mem.id, 'kangarootoken');
  const expToken = refFor(b, exp.id, 'lemurtoken');
  const skToken = refFor(b, skNode.id, 'Skillrevokemarmot');
  b.memory.retire({ nodeId: mem.id, expectedRevision: mem.revision });
  b.writeGate.submit({ kind: 'node.transition', nodeId: exp.id, expectedRevision: exp.revision, toState: 'stale', actor: 'fixture' });
  b.skill.deprecate({ nodeId: skNode.id, expectedRevision: skNode.revision });
  assert.ok(b.index.stats().total >= 3, 'the derived index is now stale and still lists the nodes');
  for (const [label, token] of [['memory', memToken], ['experience', expToken], ['skill', skToken]]) {
    assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_REF_REVOKED'), 'open ' + label);
    assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_REF_REVOKED'), 'read ' + label);
  }
  for (const query of ['kangarootoken', 'lemurtoken', 'Skillrevokemarmot']) {
    const proposed = b.disclosure.propose(query);
    assert.equal(proposed.tier, 0, 'revoked candidate must not be disclosed: ' + query);
    assert.deepEqual(proposed.messages, []); assert.deepEqual(proposed.refs, []);
    assert.deepEqual(b.disclosure.find(query).results, []);
  }
});

test('signed refs to a missing node, unsupported type or wrong schema version are REF_INVALID; a non-active supported node is REF_REVOKED', () => {
  const now = 1_800_000_000_000;
  const secret = 'stub-secret';
  const nodes = new Map([
    ['missing', undefined],
    ['other', { id: 'other', typeId: 'other.kind', schemaVersion: 1, state: 'active', data: {} }],
    ['v2', { id: 'v2', typeId: 'memory.fact', schemaVersion: 2, state: 'active', data: {} }],
    ['candidate', { id: 'candidate', typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', data: { text: 'x' } }],
  ]);
  const switches = { isEnabled: (id) => id === 'retrieval.disclosure' || id === 'memory.pack' };
  const gate = new DisclosureGate({
    switches, graph: { getNode: (id) => nodes.get(id), listNodes: () => [] },
    index: { search: () => ({ status: 'ok', candidates: [] }) },
    governance: { recordFeedback: () => { throw new Error('must not record'); } },
    contentFs: { dataRoot: os.tmpdir() }, now: () => now, secret, ttlMs: 1000,
  });
  const tokenFor = (id) => signPayload({ v: 1, n: id, e: now + 1000 }, secret);
  assert.throws(() => gate.open(tokenFor('missing')), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => gate.read({ ref: tokenFor('missing'), full: true }), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => gate.feedback({ ref: tokenFor('missing'), outcome: 'helped' }), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => gate.open(tokenFor('other')), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => gate.open(tokenFor('v2')), dErr('DISCLOSURE_REF_INVALID'));
  const openedCandidate = gate.open(tokenFor('candidate'));
  assert.equal(openedCandidate.tier, 2);
  assert.equal(openedCandidate.state, 'candidate');
  assert.deepEqual(openedCandidate.metadata, { kind: 'memory', theme: null, count: 0, title: 'x', summary: 'x' }, 'candidate open is tier-2 metadata only');
  assert.throws(() => gate.read({ ref: tokenFor('candidate'), full: true }), dErr('DISCLOSURE_REF_REVOKED'));
});

test('pack master switches gate T1/T2/T3: disabled pack nodes vanish from propose/find and existing refs are REF_REVOKED; re-enable restores', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'packsignal aardvarktoken');
  const exp = activeExperience(b, 'packsignal bumblebeetoken', { conditions: ['pk'] });
  const skNode = activeSkill(b, { name: 'Skillpacksignal', description: 'Pack skill.', body: 'packsignal caterpillar\n\n## Hard\nHARD-BODY' });
  b.index.rebuild();
  const memToken = refFor(b, mem.id, 'aardvarktoken');
  const expToken = refFor(b, exp.id, 'bumblebeetoken');
  const skToken = refFor(b, skNode.id, 'Skillpacksignal');
  const all = b.disclosure.find({ intent: 'packsignal', limit: 10 });
  assert.deepEqual([...new Set(all.results.map((item) => item.kind))].sort(), ['experience', 'memory', 'skill']);
  for (const [packSwitch, kind, token] of [['memory.pack', 'memory', memToken], ['experience.pack', 'experience', expToken], ['skill.pack', 'skill', skToken]]) {
    b.switches.setEnabled(packSwitch, false);
    assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_REF_REVOKED'), kind + ' open while pack is off');
    assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_REF_REVOKED'), kind + ' read while pack is off');
    const found = b.disclosure.find({ intent: 'packsignal', limit: 10 });
    assert.equal(found.results.some((item) => item.kind === kind), false, kind + ' must vanish from find');
    assert.ok(found.results.length >= 2, 'the other two packs stay findable');
    assert.equal(b.disclosure.propose({ query: 'packsignal', limit: 10 }).tier, 1);
    b.switches.setEnabled(packSwitch, true);
    assert.equal(b.disclosure.open({ ref: token }).kind, kind, kind + ' ref works again after re-enable');
  }
  b.switches.setEnabled('memory.pack', false); b.switches.setEnabled('experience.pack', false); b.switches.setEnabled('skill.pack', false);
  const none = b.disclosure.propose('packsignal');
  assert.equal(none.tier, 0); assert.equal(none.status, 'empty'); assert.deepEqual(none.messages, []); assert.deepEqual(none.refs, []);
  assert.deepEqual(b.disclosure.find('packsignal').results, []);
  b.switches.setEnabled('memory.pack', true); b.switches.setEnabled('experience.pack', true); b.switches.setEnabled('skill.pack', true);
});

// ---------------------------------------------------------------------------------------------
// T3 reads and budgets
// ---------------------------------------------------------------------------------------------

test('T3 memory/experience reads: explicit full or sections [body] returns the body; malformed and mixed modes fail; unknown section rejects', async (t) => {
  const b = await boot(t, { t3MaxChars: 4000 });
  const mem = activeMemory(b, 'memorybodytoken', { title: 'Memory T3 title', theme: 't3' });
  const exp = activeExperience(b, 'experiencebodytoken', { title: 'Experience T3 title', conditions: ['x'] });
  const bare = activeMemory(b, 'barememorytoken');
  b.index.rebuild();
  const mToken = refFor(b, mem.id, 'memorybodytoken');
  const eToken = refFor(b, exp.id, 'experiencebodytoken');
  const bToken = refFor(b, bare.id, 'barememorytoken');
  const full = b.disclosure.read({ ref: mToken, full: true });
  assert.equal(full.tier, 3); assert.equal(full.kind, 'memory'); assert.equal(full.ref, mToken);
  assert.equal(full.content, 'memorybodytoken'); assert.deepEqual(full.sections, ['body']); assert.equal(full.truncated, false);
  const bySection = b.disclosure.read({ ref: mToken, sections: ['body'] });
  assert.deepEqual(bySection, full);
  const expFull = b.disclosure.read({ ref: eToken, full: true });
  assert.equal(expFull.tier, 3); assert.equal(expFull.kind, 'experience'); assert.equal(expFull.content, 'experiencebodytoken');
  assert.deepEqual(expFull.sections, ['body']); assert.equal(expFull.truncated, false);
  assert.equal(b.disclosure.read({ ref: eToken, sections: ['body'] }).content, 'experiencebodytoken');
  assert.equal(b.disclosure.read({ ref: bToken, full: true }).content, 'barememorytoken');
  for (const [label, input] of [
    ['no mode', { ref: mToken }],
    ['full false only', { ref: mToken, full: false }],
    ['full non-boolean', { ref: mToken, full: 'yes' }],
    ['full plus sections', { ref: mToken, full: true, sections: ['body'] }],
    ['full plus file', { ref: mToken, full: true, file: 'SKILL.md' }],
    ['sections plus file', { ref: mToken, sections: ['body'], file: 'x' }],
    ['unknown field', { ref: mToken, full: true, extra: 1 }],
    ['sections not array', { ref: mToken, sections: 'body' }],
    ['sections empty string', { ref: mToken, sections: [''] }],
    ['sections non-string', { ref: mToken, sections: [1] }],
  ]) assert.throws(() => b.disclosure.read(input), dErr('DISCLOSURE_INVALID'), label);
  for (const bad of [null, undefined, 'token', 42, ['x']]) assert.throws(() => b.disclosure.read(bad), dErr('DISCLOSURE_INVALID'), 'read ' + String(bad));
  assert.throws(() => b.disclosure.read({ ref: mToken, sections: ['nope'] }), dErr('DISCLOSURE_SECTION_UNKNOWN'));
  assert.throws(() => b.disclosure.read({ ref: mToken, sections: ['body', 'nope'] }), dErr('DISCLOSURE_SECTION_UNKNOWN'));
  assert.throws(() => b.disclosure.read({ ref: mToken, file: 'SKILL.md' }), dErr('DISCLOSURE_INVALID'), 'file reads apply only to skills');
});

test('T3 budgets count Unicode code points: equality passes for memory full/sections, one over rejects the whole request without content', async (t) => {
  const emojiText = 'kw' + '\u{1F600}'.repeat(10); // 12 code points, 22 UTF-16 units
  assert.equal(charCount(emojiText), 12); assert.equal(emojiText.length, 22);
  const eq = await boot(t, { t3MaxChars: 12 });
  const em = activeMemory(eq, emojiText);
  eq.index.rebuild();
  const eTok = eq.disclosure.propose({ query: 'kw', limit: 1 }).refs[0];
  const er = eq.disclosure.read({ ref: eTok, full: true });
  assert.equal(er.content, emojiText); assert.equal(charCount(er.content), 12); assert.equal(er.content.length, 22);
  assert.equal(eq.disclosure.read({ ref: eTok, sections: ['body'] }).content, emojiText);
  const over = await boot(t, { t3MaxChars: 11 });
  const om = activeMemory(over, emojiText);
  over.index.rebuild();
  const oTok = over.disclosure.propose({ query: 'kw', limit: 1 }).refs[0];
  let error;
  try { over.disclosure.read({ ref: oTok, full: true }); } catch (e) { error = e; }
  assert.ok(error instanceof DisclosureGateError);
  assert.equal(error.code, 'DISCLOSURE_BUDGET_EXCEEDED');
  assert.equal('content' in error, false);
  assert.throws(() => over.disclosure.read({ ref: oTok, sections: ['body'] }), dErr('DISCLOSURE_BUDGET_EXCEEDED'));
  assert.equal(over.disclosure.open({ ref: oTok }).tier, 2, 'T2 metadata is still allowed under a small T3 budget');
  assert.equal(over.governance.listFeedback({}).length, 0);
  void em; void om;
});

test('T3 skill full/sections: required sections auto-included in document order, explicit optional marker honored, unknown section rejects the whole request, no-heading body works', async (t) => {
  const b = await boot(t, { t3MaxChars: 4000 });
  const sk = activeSkill(b, { name: 'Skillreadfullkoala', description: 'Koala read skill.', body: SKILL_BODY });
  const plain = activeSkill(b, { name: 'Skillreadplainkiwi', description: 'Kiwi plain skill.', body: 'Plain kiwi body line one.\nSecond line.' });
  b.index.rebuild();
  const token = refFor(b, sk.id, 'Skillreadfullkoala');
  const meta = b.disclosure.open({ ref: token }).metadata;
  assert.equal(meta.sections.length, 4);
  const [intro, first, optional, final] = meta.sections;
  assert.equal(optional.required, false);
  const full = b.disclosure.read({ ref: token, full: true });
  assert.equal(full.tier, 3); assert.equal(full.kind, 'skill'); assert.equal(full.ref, token); assert.equal(full.truncated, false);
  assert.deepEqual(full.sections, meta.sections.map((section) => section.id));
  for (const piece of ['Intro line here.', 'FIRST-HARD-CONTENT', 'OPTIONAL-ONLY-CONTENT', 'FINAL-HARD-CONTENT', 'SUB-TEXT-INSIDE-FINAL']) {
    assert.equal(full.content.includes(piece), true, piece);
  }
  assert.equal(full.content.startsWith('---'), false);
  const onlyOptional = b.disclosure.read({ ref: token, sections: [optional.id] });
  assert.deepEqual(onlyOptional.sections, [intro.id, first.id, optional.id, final.id]);
  for (const piece of ['Intro line here.', 'FIRST-HARD-CONTENT', 'OPTIONAL-ONLY-CONTENT', 'FINAL-HARD-CONTENT']) {
    assert.equal(onlyOptional.content.includes(piece), true, piece);
  }
  const requiredOnly = b.disclosure.read({ ref: token, sections: [final.id] });
  assert.deepEqual(requiredOnly.sections, [intro.id, first.id, final.id]);
  assert.equal(requiredOnly.content.includes('OPTIONAL-ONLY-CONTENT'), false);
  assert.equal(requiredOnly.content.includes('FINAL-HARD-CONTENT'), true);
  const reversed = b.disclosure.read({ ref: token, sections: [final.id, first.id, first.id] });
  assert.deepEqual(reversed.sections, [intro.id, first.id, final.id]);
  assert.ok(reversed.content.indexOf('FIRST-HARD-CONTENT') < reversed.content.indexOf('FINAL-HARD-CONTENT'), 'document order is preserved');
  const noOptional = b.disclosure.read({ ref: token, sections: [] });
  assert.deepEqual(noOptional.sections, [intro.id, first.id, final.id]);
  assert.equal(noOptional.content.includes('OPTIONAL-ONLY-CONTENT'), false);
  let unknown;
  try { b.disclosure.read({ ref: token, sections: [optional.id, 'sec-does-not-exist'] }); } catch (e) { unknown = e; }
  assert.ok(unknown instanceof DisclosureGateError && unknown.code === 'DISCLOSURE_SECTION_UNKNOWN');
  assert.equal('content' in unknown, false);
  for (const bad of [[1], [''], 'sec', null]) assert.throws(() => b.disclosure.read({ ref: token, sections: bad }), dErr('DISCLOSURE_INVALID'), 'sections ' + JSON.stringify(bad));
  const plainToken = refFor(b, plain.id, 'Skillreadplainkiwi');
  assert.deepEqual(b.disclosure.open({ ref: plainToken }).metadata.sections, [{ id: 'body', title: 'Body', required: true }]);
  const plainFull = b.disclosure.read({ ref: plainToken, full: true });
  assert.equal(plainFull.content.includes('Plain kiwi body line one.'), true);
  assert.equal(plainFull.content.startsWith('---'), false);
  assert.deepEqual(plainFull.sections, ['body']);
  const plainSec = b.disclosure.read({ ref: plainToken, sections: ['body'] });
  assert.equal(plainSec.content, plainFull.content);
  assert.deepEqual(plainSec.sections, ['body']);
});

test('T3 skill budgets: equality passes for full and sections, one over rejects the whole request without content', async (t) => {
  const probe = await boot(t);
  const probeSkill = activeSkill(probe, { name: 'Skillbudgetkoala', description: 'Koala budget.', body: SKILL_BODY });
  probe.index.rebuild();
  const ptoken = refFor(probe, probeSkill.id, 'Skillbudgetkoala');
  const fullContent = probe.disclosure.read({ ref: ptoken, full: true }).content;
  const pmeta = probe.disclosure.open({ ref: ptoken }).metadata;
  const finalId = pmeta.sections[3].id;
  const secContent = probe.disclosure.read({ ref: ptoken, sections: [finalId] }).content;
  const fullLen = charCount(fullContent); const secLen = charCount(secContent);
  assert.ok(fullLen > secLen && secLen > 0);
  for (const [budget, mode] of [[fullLen, 'full-exact'], [fullLen - 1, 'full-over'], [secLen, 'sections-exact'], [secLen - 1, 'sections-over']]) {
    const b = await boot(t, { t3MaxChars: budget });
    const sk = activeSkill(b, { name: 'Skillbudgetkoala', description: 'Koala budget.', body: SKILL_BODY });
    b.index.rebuild();
    const token = refFor(b, sk.id, 'Skillbudgetkoala');
    const input = mode.startsWith('full') ? { ref: token, full: true } : { ref: token, sections: [b.disclosure.open({ ref: token }).metadata.sections[3].id] };
    if (mode.endsWith('-over')) {
      let error;
      try { b.disclosure.read(input); } catch (e) { error = e; }
      assert.ok(error instanceof DisclosureGateError, mode);
      assert.equal(error.code, 'DISCLOSURE_BUDGET_EXCEEDED', mode);
      assert.equal('content' in error, false, mode);
      assert.equal(b.disclosure.open({ ref: token }).tier, 2, mode + ': T2 still allowed');
    } else {
      const got = b.disclosure.read(input);
      assert.equal(got.truncated, false, mode);
      assert.equal(charCount(got.content), budget, mode);
    }
  }
});

test('T3 skill file: only manifest-listed files, sha256/size verified against the manifest, traversal rejected; SKILL.md tamper blocks T2/T3', async (t) => {
  const b = await boot(t, { t3MaxChars: 4000 });
  const sk = activeSkill(b, { name: 'Skillfilelynx', description: 'Lynx file skill.', body: SKILL_BODY, scripts: [{ path: 'scripts/check.mjs', content: 'export const ok = 123;\n' }, { path: 'scripts/data.txt', content: 'dataset-abc' }] });
  b.index.rebuild();
  const token = refFor(b, sk.id, 'Skillfilelynx');
  const meta = b.disclosure.open({ ref: token }).metadata;
  assert.deepEqual(meta.resources, [{ path: 'scripts/check.mjs' }, { path: 'scripts/data.txt' }]);
  const check = b.disclosure.read({ ref: token, file: 'scripts/check.mjs' });
  assert.deepEqual(sortedKeys(check), ['content', 'file', 'kind', 'ref', 'sha256', 'size', 'tier', 'truncated']);
  assert.equal(check.tier, 3); assert.equal(check.kind, 'skill'); assert.equal(check.file, 'scripts/check.mjs');
  assert.equal(check.content, 'export const ok = 123;\n');
  assert.equal(check.size, Buffer.byteLength(check.content));
  assert.equal(check.sha256, createHash('sha256').update(check.content, 'utf8').digest('hex'));
  assert.equal(check.truncated, false);
  const manifestEntry = sk.data.files.find((file) => file.path === 'scripts/check.mjs');
  assert.equal(check.sha256, manifestEntry.sha256); assert.equal(check.size, manifestEntry.size);
  const md = b.disclosure.read({ ref: token, file: 'SKILL.md' });
  assert.equal(md.content.startsWith('---\n'), true);
  assert.equal(md.content.includes('FIRST-HARD-CONTENT'), true);
  const mdEntry = sk.data.files.find((file) => file.path === 'SKILL.md');
  assert.equal(md.sha256, mdEntry.sha256); assert.equal(md.size, mdEntry.size);
  for (const [bad, code] of [
    ['scripts/nope.mjs', 'DISCLOSURE_FILE_NOT_FOUND'], ['../SKILL.md', 'DISCLOSURE_FILE_NOT_FOUND'],
    ['scripts/../SKILL.md', 'DISCLOSURE_FILE_NOT_FOUND'], ['/etc/passwd', 'DISCLOSURE_FILE_NOT_FOUND'],
    ['scripts\\check.mjs', 'DISCLOSURE_FILE_NOT_FOUND'], ['', 'DISCLOSURE_INVALID'], [null, 'DISCLOSURE_INVALID'], [5, 'DISCLOSURE_INVALID'],
  ]) assert.throws(() => b.disclosure.read({ ref: token, file: bad }), dErr(code), 'file ' + JSON.stringify(bad));
  const mdPath = path.join(b.root, 'content', 'skills', sk.id, sk.data.revHash, 'SKILL.md');
  fs.appendFileSync(mdPath, '\nTAMPERED');
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => b.disclosure.read({ ref: token, sections: [] }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => b.disclosure.read({ ref: token, file: 'SKILL.md' }), dErr('DISCLOSURE_CONTENT_CHANGED'));
});

test('T3 skill file budget is exact and codepoint-based; same-size tamper and deletion are CONTENT_CHANGED; missing SKILL.md blocks T2', async (t) => {
  const fileContent = 'kl' + '\u{1F600}'.repeat(4) + '-tail'; // 11 code points, 15 UTF-16 units
  assert.equal(charCount(fileContent), 11); assert.equal(fileContent.length, 15);
  const exact = await boot(t, { t3MaxChars: 11 });
  activeSkill(exact, { name: 'Skillfilebudget', description: 'File budget.', body: 'Body\n\n## Hard\nHARD', scripts: [{ path: 'scripts/emoji.txt', content: fileContent }] });
  exact.index.rebuild();
  const etoken = exact.disclosure.propose({ query: 'Skillfilebudget', limit: 1 }).refs[0];
  assert.equal(exact.disclosure.read({ ref: etoken, file: 'scripts/emoji.txt' }).content, fileContent);
  const over = await boot(t, { t3MaxChars: 10 });
  activeSkill(over, { name: 'Skillfilebudget', description: 'File budget.', body: 'Body\n\n## Hard\nHARD', scripts: [{ path: 'scripts/emoji.txt', content: fileContent }] });
  over.index.rebuild();
  const otoken = over.disclosure.propose({ query: 'Skillfilebudget', limit: 1 }).refs[0];
  let error;
  try { over.disclosure.read({ ref: otoken, file: 'scripts/emoji.txt' }); } catch (e) { error = e; }
  assert.ok(error instanceof DisclosureGateError && error.code === 'DISCLOSURE_BUDGET_EXCEEDED');
  assert.equal('content' in error, false);
  assert.equal(over.disclosure.open({ ref: otoken }).tier, 2);

  const b = await boot(t, { t3MaxChars: 4000 });
  const sk = activeSkill(b, { name: 'Skilltampermink', description: 'Mink tamper skill.', body: 'Minkbody\n\n## Hard\nMINK-HARD', scripts: [{ path: 'scripts/a.txt', content: 'aaaa1111' }, { path: 'scripts/b.txt', content: 'bbbb2222' }] });
  b.index.rebuild();
  const token = refFor(b, sk.id, 'Skilltampermink');
  const dir = path.join(b.root, 'content', 'skills', sk.id, sk.data.revHash);
  assert.equal(b.disclosure.read({ ref: token, file: 'scripts/a.txt' }).content, 'aaaa1111');
  fs.writeFileSync(path.join(dir, 'scripts', 'a.txt'), 'AAAA1111');
  assert.throws(() => b.disclosure.read({ ref: token, file: 'scripts/a.txt' }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'same-size resource tamper');
  fs.rmSync(path.join(dir, 'scripts', 'b.txt'));
  assert.throws(() => b.disclosure.read({ ref: token, file: 'scripts/b.txt' }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'deleted manifest file');
  fs.rmSync(path.join(dir, 'SKILL.md'));
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => b.disclosure.read({ ref: token, sections: [] }), dErr('DISCLOSURE_CONTENT_CHANGED'));
});

// ---------------------------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------------------------

test('feedback validates the signature and records in governance; hurt on an active experience weakens via ExperiencePack, non-experience nodes do not change, actor defaults', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'feedbackmemtoken', { title: 'FB', theme: 'fb' });
  const exp = activeExperience(b, 'feedbackexptoken', { conditions: ['fb'] });
  const skNode = activeSkill(b, { name: 'Skillfeedbackotter', description: 'Feedback otter.', body: 'otterbody\n\n## Hard\nOTTER' });
  b.index.rebuild();
  const mToken = refFor(b, mem.id, 'feedbackmemtoken');
  const eToken = refFor(b, exp.id, 'feedbackexptoken');
  const sToken = refFor(b, skNode.id, 'Skillfeedbackotter');
  const memBefore = b.memory.get(mem.id); const expBefore = b.experience.get(exp.id); const skBefore = b.skill.get(skNode.id);
  const before = snapshot(b.store);
  const fb = b.disclosure.feedback({ ref: mToken, outcome: 'helped', note: 'useful note', actor: 'tester' });
  assert.deepEqual(sortedKeys(fb), ['actor', 'createdAt', 'id', 'nodeId', 'note', 'outcome']);
  assert.equal(fb.nodeId, mem.id); assert.equal(fb.outcome, 'helped'); assert.equal(fb.actor, 'tester'); assert.equal(fb.note, 'useful note');
  const rows = b.governance.listFeedback({ nodeId: mem.id });
  assert.equal(rows.length, 1); assert.equal(rows[0].id, fb.id);
  const expFb = b.disclosure.feedback({ ref: eToken, outcome: 'hurt' });
  assert.equal(expFb.outcome, 'hurt'); assert.equal(expFb.actor, 'disclosure-gate'); assert.equal(expFb.note, null); assert.equal(expFb.nodeId, exp.id);
  const skFb = b.disclosure.feedback({ ref: sToken, outcome: 'neutral', note: 'x' });
  assert.equal(skFb.nodeId, skNode.id); assert.equal(skFb.outcome, 'neutral');
  assert.equal(b.governance.listFeedback({ nodeId: exp.id }).length, 1);
  assert.equal(b.memory.get(mem.id).state, 'active'); assert.equal(b.memory.get(mem.id).revision, memBefore.revision);
  assert.equal(b.experience.get(exp.id).state, 'weakened'); assert.equal(b.experience.get(exp.id).revision, expBefore.revision + 1, 'hurt on an active experience routes through ExperiencePack and weakens');
  assert.equal(b.skill.get(skNode.id).state, 'active'); assert.equal(b.skill.get(skNode.id).revision, skBefore.revision);
  const after = snapshot(b.store);
  assert.equal(after.counts.governance_feedback - before.counts.governance_feedback, 3);
  assert.equal(after.counts.governance_reviews, before.counts.governance_reviews, 'growth stays off by default: no automatic review');
  assert.equal(b.memory.get(mem.id).state, 'active'); assert.equal(b.skill.get(skNode.id).state, 'active');
  const expRevision = b.graph.listRevisions(exp.id).at(-1);
  assert.equal(expRevision.actor, 'disclosure-gate'); assert.equal(expRevision.reason, 'feedback:engram_feedback');
  assert.throws(() => b.disclosure.feedback({ ref: mToken, outcome: 'helped', id: 'chosen-id' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.feedback({ ref: mToken, outcome: 'helped', extra: 1 }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.feedback({ outcome: 'helped' }), dErr('DISCLOSURE_INVALID'));
  for (const bad of [null, undefined, 'token', 42, ['x']]) assert.throws(() => b.disclosure.feedback(bad), dErr('DISCLOSURE_INVALID'), 'feedback ' + String(bad));
  assert.throws(() => b.disclosure.feedback({ ref: mToken, outcome: 'great' }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => b.disclosure.feedback({ ref: mToken }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => b.disclosure.feedback({ ref: 'bad', outcome: 'helped' }), dErr('DISCLOSURE_REF_INVALID'));
  assert.equal(b.governance.listFeedback({ nodeId: mem.id }).length, 1, 'rejected feedback must not write');
});

test('[REGRESSION] feedback re-validates the reference: retired node and disabled pack both reject with REF_REVOKED and record nothing', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'latentfeedbacktoken');
  b.index.rebuild();
  const token = b.disclosure.propose('latentfeedbacktoken').refs[0];
  b.memory.retire({ nodeId: mem.id, expectedRevision: mem.revision });
  const retired = b.memory.get(mem.id);
  assert.equal(retired.state, 'retired');
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.throws(() => b.disclosure.feedback({ ref: token, outcome: 'neutral', note: 'after retire' }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.equal(b.governance.listFeedback({ nodeId: mem.id }).length, 0, 'a revoked ref must not record feedback');
  assert.equal(b.memory.get(mem.id).state, 'retired');
  assert.equal(b.memory.get(mem.id).revision, retired.revision);
  const exp = activeExperience(b, 'latentfeedbackexptoken', { conditions: [] });
  b.index.rebuild();
  const eToken = b.disclosure.propose('latentfeedbackexptoken').refs[0];
  b.switches.setEnabled('experience.pack', false);
  assert.throws(() => b.disclosure.open({ ref: eToken }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.throws(() => b.disclosure.feedback({ ref: eToken, outcome: 'helped' }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.equal(b.governance.listFeedback({ nodeId: exp.id }).length, 0);
  assert.equal(b.experience.get(exp.id).state, 'active');
  b.switches.setEnabled('experience.pack', true);
  assert.equal(b.disclosure.feedback({ ref: eToken, outcome: 'helped' }).nodeId, exp.id, 're-enable restores feedback while the ref is live');
});

// ---------------------------------------------------------------------------------------------
// Getter first-read snapshots, remounts, accumulation, malformed inputs
// ---------------------------------------------------------------------------------------------

test('stateful getters are read once: propose/find/read/feedback/open options and constructor budgets use the first-read snapshot', async (t) => {
  const b = await boot(t, { now: () => 5_000_000_000, secret: 'getter-secret' });
  const mem = activeMemory(b, 'getterkeywordtoken');
  b.index.rebuild();
  const token = refFor(b, mem.id, 'getterkeywordtoken');
  let qReads = 0; let lReads = 0;
  const pInput = {};
  Object.defineProperty(pInput, 'query', { enumerable: true, get() { qReads += 1; return qReads === 1 ? 'getterkeywordtoken' : 'totally-unrelated-query'; } });
  Object.defineProperty(pInput, 'limit', { enumerable: true, get() { lReads += 1; return lReads === 1 ? 1 : 100; } });
  const proposed = b.disclosure.propose(pInput);
  assert.equal(qReads, 1); assert.equal(lReads, 1);
  assert.equal(proposed.tier, 1); assert.equal(proposed.refs.length, 1);
  assert.equal(decodeRef(proposed.refs[0]).n, mem.id);
  let iReads = 0; let fLimitReads = 0;
  const fInput = {};
  Object.defineProperty(fInput, 'intent', { enumerable: true, get() { iReads += 1; return iReads === 1 ? 'getterkeywordtoken' : 'unrelated'; } });
  Object.defineProperty(fInput, 'limit', { enumerable: true, get() { fLimitReads += 1; return fLimitReads === 1 ? 1 : 100; } });
  const found = b.disclosure.find(fInput);
  assert.equal(iReads, 1); assert.equal(fLimitReads, 1); assert.equal(found.results.length, 1);
  let rReads = 0; let fullReads = 0;
  const rInput = {};
  Object.defineProperty(rInput, 'ref', { enumerable: true, get() { rReads += 1; return rReads === 1 ? token : 'garbage'; } });
  Object.defineProperty(rInput, 'full', { enumerable: true, get() { fullReads += 1; return fullReads === 1 ? true : false; } });
  const readResult = b.disclosure.read(rInput);
  assert.equal(rReads, 1); assert.equal(fullReads, 1); assert.equal(readResult.content, 'getterkeywordtoken');
  let secReads = 0; let secRefReads = 0;
  const sInput = {};
  Object.defineProperty(sInput, 'ref', { enumerable: true, get() { secRefReads += 1; return secRefReads === 1 ? token : 'garbage'; } });
  Object.defineProperty(sInput, 'sections', { enumerable: true, get() { secReads += 1; return secReads === 1 ? ['body'] : ['nope']; } });
  assert.equal(b.disclosure.read(sInput).sections[0], 'body');
  assert.equal(secRefReads, 1); assert.equal(secReads, 1);
  let oReads = 0;
  const oInput = {};
  Object.defineProperty(oInput, 'ref', { enumerable: true, get() { oReads += 1; return oReads === 1 ? token : 'garbage'; } });
  assert.equal(b.disclosure.open(oInput).tier, 2); assert.equal(oReads, 1);
  const fbReads = { ref: 0, outcome: 0, note: 0, actor: 0 };
  const fbInput = {};
  Object.defineProperty(fbInput, 'ref', { enumerable: true, get() { fbReads.ref += 1; return fbReads.ref === 1 ? token : 'garbage'; } });
  Object.defineProperty(fbInput, 'outcome', { enumerable: true, get() { fbReads.outcome += 1; return fbReads.outcome === 1 ? 'helped' : 'hurt'; } });
  Object.defineProperty(fbInput, 'note', { enumerable: true, get() { fbReads.note += 1; return fbReads.note === 1 ? 'first-note' : 'second-note'; } });
  Object.defineProperty(fbInput, 'actor', { enumerable: true, get() { fbReads.actor += 1; return fbReads.actor === 1 ? 'first-actor' : 'second-actor'; } });
  const fb = b.disclosure.feedback(fbInput);
  assert.deepEqual(fbReads, { ref: 1, outcome: 1, note: 1, actor: 1 });
  assert.equal(fb.outcome, 'helped'); assert.equal(fb.note, 'first-note'); assert.equal(fb.actor, 'first-actor');
  const counts = { ttlMs: 0, t1MaxRefs: 0, t1MaxChars: 0, t3MaxChars: 0 };
  const opts = { switches: b.switches, graph: b.graph, index: b.index, governance: b.governance, contentFs: { dataRoot: b.root }, now: () => 5_000_000_000, secret: 'getter-secret' };
  const values = { ttlMs: 1234, t1MaxRefs: 2, t1MaxChars: 300, t3MaxChars: 500 };
  for (const key of Object.keys(counts)) Object.defineProperty(opts, key, { enumerable: true, get() { counts[key] += 1; return values[key]; } });
  const constructed = new DisclosureGate(opts);
  assert.deepEqual(counts, { ttlMs: 1, t1MaxRefs: 1, t1MaxChars: 1, t3MaxChars: 1 });
  assert.deepEqual({ ...constructed.status() }, { enabled: true, ttlMs: 1234, t1MaxRefs: 2, t1MaxChars: 300, t3MaxChars: 500 });
});

test('remount: self dispose/re-add keeps one switch and a fresh per-instance secret; dependency hub remount re-applies and preserves overrides', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'remountkeywordtoken');
  b.index.rebuild();
  const oldToken = b.disclosure.propose('remountkeywordtoken').refs[0];
  const oldGate = b.disclosure;
  const switchCount = b.kernel.switches.size;
  assert.equal(switchCount, 30);
  await b.handles.disclosure.dispose();
  assert.equal(b.handles.disclosure.state, 'stopped');
  const readded = b.kernel.plugin(disclosureGatePlugin);
  await readded.whenReady();
  assert.equal(readded.state, 'active');
  const fresh = b.kernel.ctx.get(DISCLOSURE_GATE_SERVICE);
  assert.notEqual(fresh, oldGate);
  assert.equal(b.kernel.switches.size, switchCount, 'remount must not duplicate the switch');
  assert.equal(b.switches.snapshot().filter((item) => item.id === 'retrieval.disclosure').length, 1);
  assert.equal(b.switches.isEnabled('retrieval.disclosure'), true);
  assert.throws(() => fresh.open({ ref: oldToken }), dErr('DISCLOSURE_REF_INVALID'), 'a fresh random secret invalidates old refs');
  const newToken = fresh.propose('remountkeywordtoken').refs[0];
  assert.equal(fresh.open({ ref: newToken }).metadata.kind, 'memory');
  b.switches.setEnabled('retrieval.disclosure', false);
  await b.handles.switches.dispose();
  assert.notEqual(readded.state, 'active', 'disclosure-gate stops while its switch hub is gone');
  const hub = b.kernel.plugin(featureSwitchHubPlugin);
  await hub.whenReady();
  await readded.whenReady();
  assert.equal(readded.state, 'active');
  const afterDep = b.kernel.ctx.get(DISCLOSURE_GATE_SERVICE);
  assert.notEqual(afterDep, fresh);
  assert.equal(afterDep.status().enabled, false, 'persisted override survives the dependency remount');
  assert.throws(() => afterDep.propose('remountkeywordtoken'), dErr('DISCLOSURE_FEATURE_DISABLED'));
  assert.equal(b.switches.snapshot().filter((item) => item.id === 'retrieval.disclosure').length, 1);
  assert.equal(b.kernel.switches.size, switchCount);
  const newHub = b.kernel.ctx.get('featureSwitches');
  assert.notEqual(newHub, b.switches);
  newHub.setEnabled('retrieval.disclosure', true);
  assert.equal(afterDep.propose('remountkeywordtoken').tier, 1);
  assert.equal(afterDep.open({ ref: afterDep.propose('remountkeywordtoken').refs[0] }).metadata.theme, null);
  assert.equal(b.graph.getNode(mem.id).state, 'active');
});

test('no persistent session catalog or accumulated list: repeated propose/open/find/read only mint refs; sqlite schema and row counts stay identical', async (t) => {
  const b = await boot(t);
  const mem = activeMemory(b, 'accumemtoken');
  activeExperience(b, 'accexptoken', { conditions: ['acc'] });
  activeSkill(b, { name: 'Skillaccumgamma', description: 'Accum gamma.', body: 'gammabodytoken\n\n## Hard\nGAMMAHARD' });
  b.index.rebuild();
  const before = snapshot(b.store);
  assert.equal(before.tables.some((name) => /disclosure|session|ref_store|catalog/i.test(name)), false, 'no session/ref store table may exist');
  for (let i = 0; i < 5; i += 1) {
    const p = b.disclosure.propose('accumemtoken');
    assert.equal(p.tier, 1);
    const o = b.disclosure.open({ ref: p.refs[0] });
    assert.equal(o.metadata.kind, 'memory');
    const f = b.disclosure.find('accexptoken');
    assert.equal(f.status, 'ok'); assert.ok(f.results.length >= 1);
    const t3 = b.disclosure.read({ ref: p.refs[0], full: true });
    assert.equal(t3.content, 'accumemtoken');
    void b.disclosure.status(); void mem;
  }
  const after = snapshot(b.store);
  assert.deepEqual(after, before, 'propose/open/find/read paths must not write any row or add any table');
  const token = b.disclosure.propose('accumemtoken').refs[0];
  assert.equal(b.disclosure.open({ ref: token }).tier, 2);
  assert.equal(b.disclosure.open({ ref: token }).tier, 2);
  assert.deepEqual(Object.keys(b.disclosure), [], 'the gate instance exposes no accumulator fields');
});

test('malformed inputs fail closed with DisclosureGateError codes for gate-level input', async (t) => {
  const b = await boot(t);
  for (const bad of [undefined, null, 42, '', '   ', [], {}, { query: '' }, { query: '   ' }, { query: 7 }]) {
    assert.throws(() => b.disclosure.propose(bad), dErr('DISCLOSURE_INVALID'), 'propose ' + String(bad));
  }
  for (const bad of [undefined, null, 42, '', '   ', [], {}, { intent: '' }, { intent: 7 }]) {
    assert.throws(() => b.disclosure.find(bad), dErr('DISCLOSURE_INVALID'), 'find ' + String(bad));
  }
  for (const bad of [undefined, null, 42, {}, { ref: 7 }, { ref: null }]) {
    assert.throws(() => b.disclosure.open(bad), dErr('DISCLOSURE_INVALID'), 'open ' + String(bad));
  }
  for (const bad of ['', 'not-a-token', 'v1..']) {
    assert.throws(() => b.disclosure.open(bad), dErr('DISCLOSURE_REF_INVALID'), 'open ' + JSON.stringify(bad));
  }
  for (const bad of [undefined, null, 42, {}, { ref: 7 }]) {
    assert.throws(() => b.disclosure.feedback(bad), dErr('DISCLOSURE_INVALID'), 'feedback ' + String(bad));
  }
  let error;
  try { b.disclosure.propose(null); } catch (e) { error = e; }
  assert.equal(error.name, 'DisclosureGateError');
  assert.ok(error instanceof DisclosureGateError);
});

// ---------------------------------------------------------------------------------------------
// [REGRESSION] T2/T3 all-manifest verification (was the confirmed K5b defect: only SKILL.md was
// re-read, so a changed script stayed invisible to open/full/sections and only read({file}) caught
// it). README: "Every manifest file is re-read and compared at every T2/T3 access (including file
// reads): missing or changed -> DISCLOSURE_CONTENT_CHANGED". Covered below with a same-size tamper.
// ---------------------------------------------------------------------------------------------

test('[REGRESSION] T2/T3 skill access re-verifies every manifest file: a same-size resource change blocks open, full, sections and file reads', async (t) => {
  const b = await boot(t, { t3MaxChars: 4000 });
  const sk = activeSkill(b, { name: 'Skilldefectowl', description: 'Owl defect skill.', body: 'Owlbody\n\n## Hard\nOWL-HARD-BODY', scripts: [{ path: 'scripts/check.mjs', content: '0123456789abcdef' }, { path: 'scripts/other.txt', content: 'other-resource' }] });
  b.index.rebuild();
  const token = b.disclosure.propose({ query: 'Skilldefectowl', limit: 1 }).refs[0];
  assert.equal(b.disclosure.open({ ref: token }).kind, 'skill');
  assert.equal(b.disclosure.read({ ref: token, full: true }).content.includes('OWL-HARD-BODY'), true);
  const scriptPath = path.join(b.root, 'content', 'skills', sk.id, sk.data.revHash, 'scripts', 'check.mjs');
  const original = fs.readFileSync(scriptPath);
  const changed = Buffer.from(original);
  changed[0] = changed[0] === 0x30 ? 0x31 : 0x30;
  assert.equal(changed.length, original.length, 'same-size tamper: only the sha256 differs');
  assert.notEqual(createHash('sha256').update(changed).digest('hex'), createHash('sha256').update(original).digest('hex'));
  fs.writeFileSync(scriptPath, changed);
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'T2 open must verify every manifest file');
  assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'T3 full must verify every manifest file');
  assert.throws(() => b.disclosure.read({ ref: token, sections: [] }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'T3 sections must verify every manifest file');
  assert.throws(() => b.disclosure.read({ ref: token, file: 'scripts/other.txt' }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'a file read must fail when another manifest file changed');
  assert.throws(() => b.disclosure.read({ ref: token, file: 'scripts/check.mjs' }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  fs.rmSync(scriptPath);
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'a deleted manifest file is also CONTENT_CHANGED');
});

// ---------------------------------------------------------------------------------------------
// [REGRESSION] locks for the confirmed red-team gaps fixed in the K5b working tree
// ---------------------------------------------------------------------------------------------

test('[REGRESSION] headings inside fenced code blocks are not sections and cannot mark a required section optional', async (t) => {
  const b = await boot(t);
  const body = '## Setup\nBefore.\n\n\x60\x60\x60bash\n## fake heading <!-- engram:optional -->\necho KEEP_ME_IN_REQUIRED\n\x60\x60\x60\n\n~~~\n## tilde fake\n~~~\n\nTAIL-OF-SETUP\n';
  const sk = activeSkill(b, { name: 'Skillfencedowl2', description: 'Fence parse test.', body });
  b.index.rebuild();
  const token = refFor(b, sk.id, 'Skillfencedowl2');
  const meta = b.disclosure.open({ ref: token }).metadata;
  assert.equal(meta.sections.length, 1, 'only the real H2 outside fences is a section');
  assert.equal(meta.sections[0].title, 'Setup');
  assert.equal(meta.sections[0].required, true);
  const selected = b.disclosure.read({ ref: token, sections: [meta.sections[0].id] });
  assert.equal(selected.content.includes('KEEP_ME_IN_REQUIRED'), true);
  assert.equal(selected.content.includes('## fake heading'), true, 'fenced text stays inside the required section body');
  assert.equal(selected.content.includes('TAIL-OF-SETUP'), true);
  assert.deepEqual(b.disclosure.read({ ref: token, full: true }).sections, [meta.sections[0].id]);
});

test('[REGRESSION] retrieval.index off returns paused T0/T2 shapes for propose/find while embedding paused stays paused; no throw, no injection', async (t) => {
  const b = await boot(t);
  activeMemory(b, 'indexoffkeywordtoken');
  b.index.rebuild();
  b.switches.setEnabled('retrieval.index', false);
  const proposed = b.disclosure.propose('indexoffkeywordtoken');
  assert.equal(proposed.tier, 0); assert.equal(proposed.injected, false); assert.equal(proposed.status, 'paused');
  assert.equal(proposed.code, 'INDEX_FEATURE_DISABLED'); assert.equal(typeof proposed.reason, 'string'); assert.ok(proposed.reason.length > 0);
  assert.deepEqual(proposed.messages, []); assert.deepEqual(proposed.refs, []);
  assert.deepEqual(sortedKeys(proposed), ['code', 'injected', 'messages', 'reason', 'refs', 'status', 'tier']);
  const found = b.disclosure.find('indexoffkeywordtoken');
  assert.equal(found.tier, 2); assert.equal(found.status, 'paused'); assert.equal(found.code, 'INDEX_FEATURE_DISABLED');
  assert.deepEqual(found.results, []);
  assert.deepEqual(sortedKeys(found), ['code', 'reason', 'results', 'status', 'tier']);
  assert.throws(() => b.disclosure.propose({ query: 'indexoffkeywordtoken', limit: 0 }), dErr('DISCLOSURE_INVALID'), 'gate-level limit validation still runs while paused');
  b.switches.setEnabled('retrieval.index', true);
  assert.equal(b.disclosure.propose('indexoffkeywordtoken').tier, 1);
  b.switches.setEnabled('retrieval.embedding', false);
  assert.equal(b.disclosure.propose('indexoffkeywordtoken').code, 'EMBEDDING_DISABLED');
  assert.equal(b.disclosure.find('indexoffkeywordtoken').code, 'EMBEDDING_DISABLED');
  b.switches.setEnabled('retrieval.embedding', true);
});

test('[REGRESSION] an oversized T1 token is skipped rather than stopping the scan: a later shorter token still fits the budget', async (t) => {
  const now = 1_800_000_000_000; const secret = 'skip-secret'; const ttlMs = 1000;
  const longId = 'longnode-' + 'x'.repeat(120);
  const shortId = 'shortnode';
  const nodeSpec = (id, textValue) => ({ id, typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: textValue, theme: 'skip' } });
  const probe = await boot(t, { now: () => now, secret, ttlMs });
  probe.graph.createNode(nodeSpec(longId, 'sharedskiptoken'));
  probe.graph.createNode(nodeSpec(shortId, 'sharedskiptoken extrawordssothattheshortnodehasmoreterms'));
  probe.index.rebuild();
  const all = probe.disclosure.find({ intent: 'sharedskiptoken', limit: 10 });
  assert.equal(all.status, 'ok'); assert.equal(all.results.length, 2);
  const order = all.results.map((item) => decodeRef(item.ref).n);
  assert.equal(order[0], longId, 'precondition: the long-id (longer-token) node ranks first');
  assert.equal(order[1], shortId);
  const shortToken = signPayload({ v: 1, n: shortId, e: now + ttlMs }, secret);
  const longToken = signPayload({ v: 1, n: longId, e: now + ttlMs }, secret);
  assert.ok(longToken.length > shortToken.length);
  const budget = charCount(T1_HEADER) + 1 + charCount(shortToken);
  assert.ok(budget < charCount(T1_HEADER) + 1 + charCount(longToken));
  const b = await boot(t, { now: () => now, secret, ttlMs, t1MaxChars: budget });
  b.graph.createNode(nodeSpec(longId, 'sharedskiptoken'));
  b.graph.createNode(nodeSpec(shortId, 'sharedskiptoken extrawordssothattheshortnodehasmoreterms'));
  b.index.rebuild();
  const result = b.disclosure.propose({ query: 'sharedskiptoken', limit: 10 });
  assert.equal(result.tier, 1, 'the scan must continue past an oversized token');
  assert.equal(result.refs.length, 1);
  assert.equal(result.refs[0], shortToken, 'the later shorter token is returned');
  assert.equal(decodeRef(result.refs[0]).n, shortId);
  assert.equal(charCount(result.messages[0].content), budget);
  assert.equal(result.messages[0].content, T1_HEADER + ' ' + shortToken);
});

test('[REGRESSION] non-canonical base64url signature encodings are rejected even when they decode to the same HMAC bytes', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const b = await boot(t, { now: () => clock.value, secret: 'canon-secret', ttlMs: 1000 });
  activeMemory(b, 'canonicaltoken'); b.index.rebuild();
  const token = b.disclosure.propose('canonicaltoken').refs[0];
  assert.equal(b.disclosure.open({ ref: token }).tier, 2);
  const [prefix, payload, sig] = token.split('.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const decoded = Buffer.from(sig, 'base64url');
  let alt = null;
  for (const ch of alphabet) {
    if (ch === sig[sig.length - 1]) continue;
    const candidate = sig.slice(0, -1) + ch;
    if (Buffer.from(candidate, 'base64url').equals(decoded)) { alt = candidate; break; }
  }
  assert.ok(alt, 'a non-canonical last character must exist for a 43-char base64url signature');
  assert.notEqual(alt, sig);
  assert.equal(Buffer.from(alt, 'base64url').equals(decoded), true, 'same HMAC bytes');
  assert.throws(() => b.disclosure.open([prefix, payload, alt].join('.')), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => b.disclosure.read({ ref: [prefix, payload, alt].join('.'), full: true }), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => b.disclosure.feedback({ ref: [prefix, payload, alt].join('.'), outcome: 'neutral' }), dErr('DISCLOSURE_REF_INVALID'));
  assert.equal(b.disclosure.open({ ref: token }).tier, 2, 'the canonical token still opens');
});

test('[REGRESSION] skill file paths must be safe relative paths: traversal, dot/empty segments, backslashes and drive paths are FILE_NOT_FOUND', async (t) => {
  const b = await boot(t, { t3MaxChars: 4000 });
  const sk = activeSkill(b, { name: 'Skillpatharmadillo', description: 'Path skill.', body: 'Pathbody\n\n## Hard\nPATH-HARD', scripts: [{ path: 'scripts/ok.txt', content: 'ok-data' }] });
  b.index.rebuild();
  const token = refFor(b, sk.id, 'Skillpatharmadillo');
  assert.equal(b.disclosure.read({ ref: token, file: 'scripts/ok.txt' }).content, 'ok-data');
  for (const bad of ['scripts//ok.txt', 'scripts/./ok.txt', './scripts/ok.txt', 'scripts/../SKILL.md', '../SKILL.md', '/scripts/ok.txt', 'scripts\\ok.txt', 'C:/scripts/ok.txt', 'c:scripts/ok.txt', '..', '.', 'scripts/.', 'scripts/..']) {
    assert.throws(() => b.disclosure.read({ ref: token, file: bad }), dErr('DISCLOSURE_FILE_NOT_FOUND'), 'file ' + JSON.stringify(bad));
  }
});

test('[REGRESSION] T3 omits an empty title and only returns a non-empty title when the node has one', async (t) => {
  const b = await boot(t);
  const titled = activeMemory(b, 'titledmemorytoken', { title: 'A real title' });
  const bare = activeMemory(b, 'barememorytoken');
  const bareExp = activeExperience(b, 'bareexptoken', { conditions: [] });
  b.index.rebuild();
  const t1 = b.disclosure.read({ ref: refFor(b, titled.id, 'titledmemorytoken'), full: true });
  assert.equal(t1.title, 'A real title');
  const t2 = b.disclosure.read({ ref: refFor(b, bare.id, 'barememorytoken'), full: true });
  assert.equal('title' in t2, false, 'an absent title is omitted');
  const t3 = b.disclosure.read({ ref: refFor(b, bareExp.id, 'bareexptoken'), full: true });
  assert.equal('title' in t3, false, 'a missing experience title is omitted rather than empty string');
});
