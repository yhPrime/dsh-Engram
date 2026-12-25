// M4 S2: TTL expiry sweep (own method) and optional semantic duplicate detection.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { autoProductionPlugin } from '../../auto-production/src/index.js';
import { registerMemoryDefinition } from '../../../packs/memory/src/index.js';
import { registerExperienceDefinition } from '../../../packs/experience/src/index.js';
import {
  GraphOrganizer, GraphOrganizeError, GRAPH_ORGANIZE_SERVICE, graphOrganizePlugin,
} from '../src/index.js';

const NOW = '2026-01-15T00:00:00.000Z';
const WIN = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-02-01T00:00:00.000Z' };
const LEDGER = 'engram_graph_organize_items';
const AUDIT = 'engram_graph_organize_audit';
const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const isGraphError = (code) => (error) => error instanceof GraphOrganizeError && error.code === code;

function makeProvider(counter) {
  return {
    id: 'm4s2-provider', policyVersion: 'm4s2-policy-v1',
    decide() { counter.count += 1; return { decision: 'dormant', reason: 'fixture', rules: ['fixture'], evidence: null }; },
  };
}

async function boot(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4s2-graph-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(featureSwitchHubPlugin);
  if (options.withEmbedding !== false) await mount(embeddingLocalPlugin);
  await mount(governancePlugin);
  const schemas = kernel.ctx.get('schemaRegistry');
  const switches = kernel.ctx.get('featureSwitches');
  registerMemoryDefinition(schemas, switches);
  registerExperienceDefinition(schemas, switches);
  await mount(autoProductionPlugin);
  if (options.mountGraph !== false) await mount(graphOrganizePlugin, options.graphConfig);
  return {
    kernel, root, store: kernel.ctx.get('sqliteStore'), gate: kernel.ctx.get('writeGate'),
    graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'),
    schemas, switches, embedding: options.withEmbedding === false ? null : kernel.ctx.get('embeddingLocal'),
    auto: kernel.ctx.get('autoProduction'),
    organizer: options.mountGraph === false ? null : kernel.ctx.get(GRAPH_ORGANIZE_SERVICE),
  };
}

function createActive(b, typeId, data) {
  let node = b.gate.submit({ kind: 'node.create', typeId, schemaVersion: 1, data, actor: 'm4s2-fixture' });
  if (typeId === 'experience.lesson') node = b.gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState: 'verified', actor: 'm4s2-fixture' });
  return b.gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState: 'active', actor: 'm4s2-fixture' });
}

function seedEvent(store, sessionId, seq) {
  const eventId = `${sessionId}:${seq}`;
  const occurredAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, occurredAt, 'user.message', 'user', `raw/events/test/${sessionId}/${seq}.jsonl`,
    null, null, `turn-${seq}`, 'conversation', 'a'.repeat(64), occurredAt,
  );
  return eventId;
}

function seedCandidate(store, seqState, overrides = {}) {
  const seq = overrides.seq ?? (seqState.value += 1);
  const sessionId = overrides.sessionId ?? 'm4s2';
  const eventId = seedEvent(store, sessionId, seq);
  const candidateId = overrides.candidateId ?? `m4s2-cand-${seq}`;
  const kind = overrides.kind ?? 'memory';
  const data = overrides.data ?? { text: 'Test fact ' + candidateId, scope: 'repo', environment: 'ci' };
  const canonicalKey = overrides.canonicalKey ?? 'key:' + candidateId;
  const createdAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, kind, JSON.stringify(data), overrides.operation ?? 'remember', canonicalKey,
    JSON.stringify([eventId]), overrides.independenceKey ?? 'independence:' + candidateId, null, 'test-extractor', 'candidate-policy-1', createdAt,
  );
  return { candidateId, eventId, seq };
}

function tableCount(store, table) { return store.get(`SELECT COUNT(*) AS n FROM ${table}`).n; }

test('expireDue sweeps due active memory to expired and experience to stale, respects limit, is idempotent, and does not call threshold or write ledger', async (t) => {
  const counter = { count: 0 };
  const b = await boot(t, { graphConfig: { thresholdProvider: makeProvider(counter) } });
  const m1 = createActive(b, 'memory.fact', { text: 'Memory due first', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-05T00:00:00.000Z' });
  const m2 = createActive(b, 'memory.fact', { text: 'Memory due third', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-10T00:00:00.000Z' });
  const e1 = createActive(b, 'experience.lesson', { text: 'Experience due second', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-08T00:00:00.000Z' });
  const future = createActive(b, 'memory.fact', { text: 'Memory future', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-02-01T00:00:00.000Z', validUntil: '2026-03-01T00:00:00.000Z' });
  const unbounded = createActive(b, 'memory.fact', { text: 'Memory unbounded', kind: 'fact', scope: 'repo', environment: 'ci' });
  const before = { governanceReviews: tableCount(b.store, 'governance_reviews') };

  const first = b.organizer.expireDue({ now: NOW, limit: 1 });
  assert.equal(first.status, 'ok'); assert.equal(first.state, 'ok'); assert.equal(first.enabled, true);
  assert.equal(first.scanned, 5); assert.equal(first.due, 3); assert.equal(first.limit, 1);
  assert.equal(first.transitioned, 1); assert.equal(first.expired, 1); assert.equal(first.staled, 0); assert.equal(first.remainingDue, 2);
  assert.deepEqual(first.errors, []);
  assert.equal(first.results[0].nodeId, m1.id); assert.equal(first.results[0].toState, 'expired');
  assert.equal(b.graph.getNode(m1.id).state, 'expired'); assert.equal(b.graph.getNode(m1.id).revision, m1.revision + 1);
  assert.equal(b.graph.getNode(m2.id).state, 'active'); assert.equal(b.graph.getNode(e1.id).state, 'active');
  assert.equal(tableCount(b.store, 'governance_reviews'), before.governanceReviews + 1);
  assert.equal(tableCount(b.store, AUDIT), 1);
  assert.equal(tableCount(b.store, LEDGER), 0);
  assert.equal(counter.count, 0, 'expireDue never invokes the threshold provider');

  const second = b.organizer.expireDue({ now: Date.parse(NOW), limit: 10 });
  assert.equal(second.status, 'ok'); assert.equal(second.due, 2); assert.equal(second.transitioned, 2);
  assert.equal(second.expired, 1); assert.equal(second.staled, 1); assert.equal(second.remainingDue, 0);
  assert.deepEqual(second.results.map((item) => [item.nodeId, item.toState]), [[e1.id, 'stale'], [m2.id, 'expired']]);
  assert.equal(b.graph.getNode(e1.id).state, 'stale'); assert.equal(b.graph.getNode(m2.id).state, 'expired');
  assert.equal(b.graph.getNode(future.id).state, 'active'); assert.equal(b.graph.getNode(unbounded.id).state, 'active');
  assert.equal(tableCount(b.store, LEDGER), 0, 'TTL sweep never writes organizer ledger rows');
  assert.equal(b.organizer.status().pending, 0, 'TTL sweep does not change organizer candidate queue');
  assert.equal(counter.count, 0);

  const reviews = (nodeId) => b.governance.listReviews({ nodeId }).filter((item) => item.id.startsWith('auto-ttl-review:'));
  for (const [node, toState] of [[m1, 'expired'], [e1, 'stale'], [m2, 'expired']]) {
    const rows = reviews(node.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].decision, 'approve');
    assert.equal(rows[0].reviewer, 'auto-governor:ttl-v1');
    const note = JSON.parse(rows[0].note);
    assert.equal(note.action, 'ttl-expired'); assert.equal(note.previousState, 'active'); assert.equal(note.toState, toState);
    assert.equal(note.policyVersion, 'ttl-v1');
    const audits = b.store.all(`SELECT * FROM ${AUDIT} WHERE node_id = ? AND action = 'lifecycle.expire'`, node.id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].from_state, 'active'); assert.equal(audits[0].to_state, toState);
    assert.equal(audits[0].reviewer, 'auto-governor:ttl-v1');
    const detail = JSON.parse(audits[0].detail_json);
    assert.equal(detail.policyVersion, 'ttl-v1'); assert.equal(detail.reason, 'ttl-expired'); assert.equal(detail.reviewId, rows[0].id);
    assert.match(audits[0].candidate_id, /^ttl:/);
  }

  const beforeThird = tableCount(b.store, AUDIT);
  const reviewsBefore = tableCount(b.store, 'governance_reviews');
  const third = b.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(third.status, 'ok'); assert.equal(third.due, 0); assert.equal(third.transitioned, 0); assert.equal(third.remainingDue, 0);
  assert.deepEqual(third.results, []); assert.deepEqual(third.errors, []);
  assert.equal(tableCount(b.store, AUDIT), beforeThird); assert.equal(tableCount(b.store, 'governance_reviews'), reviewsBefore);
  assert.equal(b.graph.getNode(m1.id).state, 'expired'); assert.equal(b.graph.getNode(m2.id).state, 'expired');
  assert.equal(b.graph.getNode(e1.id).state, 'stale'); assert.equal(counter.count, 0);
});

test('expireDue records a malformed active node in errors, continues with other due nodes, and paused/input refusals do not write', async (t) => {
  const b = await boot(t, { graphConfig: { thresholdProvider: makeProvider({ count: 0 }) } });
  const bad = createActive(b, 'memory.fact', { text: 'Bad window', kind: 'fact', scope: 'repo', environment: 'ci', validUntil: '2026-01-02T00:00:00.000Z' });
  b.store.run('UPDATE gam_node_revisions SET data_json = ? WHERE node_id = ? AND revision = ?',
    JSON.stringify({ text: 'Bad window', kind: 'fact', scope: 'repo', environment: 'ci', validUntil: 'not-a-date' }), bad.id, bad.revision);
  const good = createActive(b, 'memory.fact', { text: 'Good due window', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-03T00:00:00.000Z' });

  const first = b.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(first.status, 'degraded'); assert.equal(first.state, 'degraded');
  assert.equal(first.errors.length, 1); assert.equal(first.errors[0].nodeId, bad.id); assert.equal(first.errors[0].code, 'GRAPH_ORGANIZE_VALIDITY_INVALID');
  assert.equal(first.due, 1); assert.equal(first.transitioned, 1); assert.equal(first.expired, 1);
  assert.equal(first.results[0].nodeId, good.id);
  assert.equal(b.graph.getNode(good.id).state, 'expired'); assert.equal(b.graph.getNode(bad.id).state, 'active'); assert.equal(b.graph.getNode(bad.id).revision, bad.revision);
  assert.equal(b.store.all(`SELECT * FROM ${AUDIT} WHERE action = 'lifecycle.expire'`).length, 1);
  const second = b.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(second.status, 'degraded'); assert.equal(second.due, 0); assert.equal(second.transitioned, 0); assert.equal(second.errors.length, 1);
  assert.equal(b.graph.getNode(bad.id).state, 'active');

  for (const [label, input] of [
    ['null', null], ['array', []], ['unknown', { nope: 1 }], ['limit zero', { limit: 0 }], ['limit over max', { limit: 1001 }],
    ['now bad', { now: 'tomorrow' }], ['now null', { now: null }], ['now max', { now: Number.MAX_VALUE }],
    ['now negative max', { now: -Number.MAX_VALUE }], ['now just out of date range', { now: 8640000000000001 }],
  ]) {
    assert.throws(() => b.organizer.expireDue(input), isGraphError('GRAPH_ORGANIZE_INVALID'), label);
  }

  const pausedBoot = await boot(t, { withEmbedding: false, graphConfig: { thresholdProvider: makeProvider({ count: 0 }) } });
  const active = createActive(pausedBoot, 'memory.fact', { text: 'Paused due', kind: 'fact', scope: 'repo', environment: 'ci', validUntil: '2026-01-02T00:00:00.000Z' });
  pausedBoot.switches.setEnabled('graph.organize', false);
  assert.equal(pausedBoot.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'engram_graph_organize_audit'"), undefined, 'no organizer schema exists before sweep');
  const reviewsBefore = tableCount(pausedBoot.store, 'governance_reviews');
  const paused = pausedBoot.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(paused.status, 'paused'); assert.equal(paused.enabled, false); assert.equal(paused.code, 'GRAPH_ORGANIZE_FEATURE_DISABLED');
  assert.equal(paused.transitioned, 0); assert.equal(paused.due, 0); assert.deepEqual(paused.errors, []);
  assert.equal(pausedBoot.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'engram_graph_organize_audit'"), undefined, 'paused sweep writes nothing, not even schema');
  assert.equal(pausedBoot.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'engram_graph_organize_items'"), undefined);
  assert.equal(tableCount(pausedBoot.store, 'governance_reviews'), reviewsBefore);
  assert.equal(pausedBoot.graph.getNode(active.id).state, 'active');
});

test('expireDue recomputes remainingDue after a partial batch failure and succeeds on retry', async (t) => {
  const b = await boot(t, { graphConfig: { thresholdProvider: makeProvider({ count: 0 }) } });
  const bad = createActive(b, 'memory.fact', { text: 'TTL failed batch item', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-05T00:00:00.000Z' });
  const good = createActive(b, 'memory.fact', { text: 'TTL successful batch item', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-03T00:00:00.000Z' });
  b.store.exec(`CREATE TRIGGER m4s2_ttl_forced_fail BEFORE UPDATE OF state ON gam_nodes WHEN NEW.id = '${bad.id}' AND NEW.state = 'expired' BEGIN SELECT RAISE(ABORT, 'forced ttl transition failure'); END`);

  const first = b.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(first.status, 'degraded');
  assert.equal(first.due, 2);
  assert.equal(first.transitioned, 1);
  assert.equal(first.expired, 1);
  assert.equal(first.staled, 0);
  assert.equal(first.remainingDue, 1, 'the failed due node still remains due after the batch');
  assert.equal(first.errors.length, 1);
  assert.equal(first.errors[0].nodeId, bad.id);
  assert.match(first.errors[0].message, /forced ttl transition failure/i);
  assert.equal(b.graph.getNode(bad.id).state, 'active');
  assert.equal(b.graph.getNode(good.id).state, 'expired');
  assert.equal(b.store.all(`SELECT * FROM ${AUDIT} WHERE action = 'lifecycle.expire'`).length, 1);

  b.store.exec('DROP TRIGGER m4s2_ttl_forced_fail');
  const second = b.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(second.status, 'ok');
  assert.equal(second.due, 1);
  assert.equal(second.transitioned, 1);
  assert.equal(second.expired, 1);
  assert.equal(second.remainingDue, 0);
  assert.deepEqual(second.errors, []);
  assert.equal(second.results[0].nodeId, bad.id);
  assert.equal(b.graph.getNode(bad.id).state, 'expired');
  const third = b.organizer.expireDue({ now: NOW, limit: 10 });
  assert.equal(third.due, 0); assert.equal(third.remainingDue, 0); assert.equal(third.transitioned, 0);
});

test('semantic dedupe merges only high-confidence equivalent candidates in the same type/scope/environment/overlap, attaches evidence, and audits it', async (t) => {
  const counter = { count: 0 };
  const b = await boot(t, { graphConfig: { thresholdProvider: makeProvider(counter), policyVersion: 'm4s2-policy-v1' } });
  assert.equal(b.embedding.status().available, true);
  const modelId = b.embedding.status().modelId;
  const seq = { value: 0 };
  const base = { kind: 'fact', scope: 'repo', environment: 'ci', ...WIN };
  const textA = 'User prefers green tea in the morning';
  const a = seedCandidate(b.store, seq, { candidateId: 'semantic-a', canonicalKey: 'semantic:key:a', data: { ...base, text: textA } });
  const bNear = seedCandidate(b.store, seq, { candidateId: 'semantic-b', canonicalKey: 'semantic:key:b', data: { ...base, text: textA + '.' } });
  const c = seedCandidate(b.store, seq, { candidateId: 'semantic-c', canonicalKey: 'semantic:key:c', data: { ...base, text: 'User prefers coffee in the afternoon' } });
  const d = seedCandidate(b.store, seq, { candidateId: 'semantic-d', canonicalKey: 'semantic:key:d', data: { ...base, scope: 'other', text: textA + '.' } });
  const e = seedCandidate(b.store, seq, { candidateId: 'semantic-e', canonicalKey: 'semantic:key:e', data: { ...base, environment: 'prod', text: textA + '.' } });
  const f = seedCandidate(b.store, seq, { candidateId: 'semantic-f', canonicalKey: 'semantic:key:f', data: { ...base, text: textA + '.', validFrom: '2026-03-01T00:00:00.000Z', validUntil: '2026-04-01T00:00:00.000Z' } });

  const ra = b.organizer.organizeCandidate(a.candidateId);
  assert.equal(ra.status, 'dormant'); assert.equal(ra.nodeId, 'auto:semantic-a');
  assert.equal(counter.count, 1);
  const rb = b.organizer.organizeCandidate(bNear.candidateId);
  assert.equal(rb.status, 'duplicate'); assert.equal(rb.decision, 'duplicate'); assert.equal(rb.duplicateOf, ra.nodeId); assert.equal(rb.nodeId, ra.nodeId);
  assert.equal(rb.duplicateKind, 'semantic'); assert.equal(rb.threshold, 0.97); assert.equal(rb.modelId, modelId); assert.ok(rb.similarity >= 0.97 && rb.similarity <= 1);
  assert.equal(counter.count, 1, 'semantic duplicate never calls the threshold provider');
  assert.equal(b.graph.getNode('auto:semantic-b'), undefined); assert.equal(b.graph.getNode('auto:semantic-a').state, 'candidate');
  const bRow = b.store.get(`SELECT * FROM ${LEDGER} WHERE candidate_id = ?`, bNear.candidateId);
  assert.equal(bRow.status, 'duplicate'); assert.equal(bRow.is_fact, 0); assert.equal(bRow.duplicate_of, ra.nodeId);
  const auditB = b.store.get(`SELECT * FROM ${AUDIT} WHERE candidate_id = ? AND action = 'dedupe.evidence'`, bNear.candidateId);
  const detailB = JSON.parse(auditB.detail_json);
  assert.equal(detailB.duplicateKind, 'semantic'); assert.equal(detailB.duplicateOf, ra.nodeId); assert.equal(detailB.modelId, modelId);
  assert.equal(detailB.threshold, 0.97); assert.equal(detailB.similarity, rb.similarity); assert.ok(detailB.evidenceAdded >= 1);
  const evidence = b.governance.listEvidence({ nodeId: ra.nodeId });
  assert.equal(evidence.length, 2, 'representative keeps its own evidence and receives the duplicate candidate evidence');
  assert.equal(evidence.every((item) => item.actor === 'auto-governor:m4s2-policy-v1'), true);

  const rc = b.organizer.organizeCandidate(c.candidateId);
  assert.equal(rc.status, 'dormant'); assert.notEqual(rc.nodeId, ra.nodeId); assert.equal(counter.count, 2);
  for (const [item, count] of [[d, 3], [e, 4], [f, 5]]) {
    const result = b.organizer.organizeCandidate(item.candidateId);
    assert.equal(result.status, 'dormant', item.candidateId + ' must not be merged across scope/environment/validity');
    assert.notEqual(result.nodeId, ra.nodeId);
    assert.equal(counter.count, count);
  }
  assert.equal(b.store.get(`SELECT COUNT(*) AS n FROM ${LEDGER} WHERE is_fact = 0 AND status = 'duplicate'`).n, 1);
  assert.equal(b.store.get(`SELECT COUNT(*) AS n FROM gam_nodes`).n, 5);
});

test('semantic dedupe fails closed to exact-only when embeddingLocal is missing, unavailable, or throws', async (t) => {
  const counter = { count: 0 };
  const provider = makeProvider(counter);
  const b = await boot(t, { withEmbedding: false, graphConfig: { thresholdProvider: provider } });
  const seq = { value: 0 };
  const text = 'User keeps a backup before upgrading';
  const base = { text, kind: 'fact', scope: 'noembed', environment: 'ci' };
  const a = seedCandidate(b.store, seq, { candidateId: 'noembed-a', canonicalKey: 'noembed:a', data: base });
  const near = seedCandidate(b.store, seq, { candidateId: 'noembed-b', canonicalKey: 'noembed:b', data: { ...base, text: text + '.' } });
  assert.equal(b.organizer.organizeCandidate(a.candidateId).status, 'dormant');
  const rn = b.organizer.organizeCandidate(near.candidateId);
  assert.equal(rn.status, 'dormant'); assert.notEqual(rn.nodeId, 'auto:noembed-a'); assert.equal(b.graph.getNode('auto:noembed-b').state, 'candidate');
  assert.equal(counter.count, 2);

  const makeOrg = (embeddingLocal) => new GraphOrganizer({
    store: b.store, gate: b.gate, graph: b.graph, governance: b.governance, schemas: b.schemas, switches: b.switches,
    autoProduction: () => b.auto, thresholdProvider: provider, embeddingLocal,
  });
  const unavailable = makeOrg({ status: () => ({ available: false, reason: 'off' }), embed() { throw new Error('must not be called'); } });
  const c = seedCandidate(b.store, seq, { candidateId: 'unavailable-a', canonicalKey: 'unavailable:a', data: { ...base, scope: 'unavailable', text: 'Unavailable provider candidate' } });
  const cn = seedCandidate(b.store, seq, { candidateId: 'unavailable-b', canonicalKey: 'unavailable:b', data: { ...base, scope: 'unavailable', text: 'Unavailable provider candidate.' } });
  assert.equal(unavailable.organizeCandidate(c.candidateId).status, 'dormant');
  assert.equal(unavailable.organizeCandidate(cn.candidateId).status, 'dormant');
  assert.equal(b.graph.getNode('auto:unavailable-b').state, 'candidate');

  const throwing = makeOrg({ status: () => ({ available: true, modelId: 'fake', dimension: 8 }), embed() { throw new Error('provider boom'); } });
  const d = seedCandidate(b.store, seq, { candidateId: 'throw-a', canonicalKey: 'throw:a', data: { ...base, scope: 'throw', text: 'Throwing provider candidate' } });
  const dn = seedCandidate(b.store, seq, { candidateId: 'throw-b', canonicalKey: 'throw:b', data: { ...base, scope: 'throw', text: 'Throwing provider candidate.' } });
  assert.equal(throwing.organizeCandidate(d.candidateId).status, 'dormant');
  assert.equal(throwing.organizeCandidate(dn.candidateId).status, 'dormant');
  assert.equal(b.graph.getNode('auto:throw-b').state, 'candidate');
  assert.equal(b.store.get(`SELECT COUNT(*) AS n FROM ${AUDIT} WHERE action = 'dedupe.evidence'`).n, 0);
});

test('semantic dedupe rejects embedding vectors whose length differs from status.dimension and stays exact-only', async (t) => {
  const counter = { count: 0 };
  const provider = makeProvider(counter);
  const b = await boot(t, { withEmbedding: false, graphConfig: { thresholdProvider: provider } });
  const seq = { value: 0 };
  const makeOrg = (embeddingLocal) => new GraphOrganizer({
    store: b.store, gate: b.gate, graph: b.graph, governance: b.governance, schemas: b.schemas, switches: b.switches,
    autoProduction: () => b.auto, thresholdProvider: provider, embeddingLocal,
  });
  const text = 'User keeps a backup before upgrading';
  const status = () => ({ available: true, modelId: 'fake-dim2', dimension: 2 });
  const wrap = (vector) => ({ modelId: 'fake-dim2', dimension: 2, vector });
  const failures = [];
  const expect = (local, condition, message) => { if (!condition) local.push(message); };
  const runBranch = (label, fn) => {
    const local = [];
    try { fn(local); } catch (error) { local.push('threw ' + (error && error.message ? error.message : String(error))); }
    if (local.length > 0) failures.push(label + ': ' + local.join(' | '));
  };
  const malformed = [
    ['too-long', [1, 0, 0], 'badvec3'], ['too-short', [1], 'badvec1'], ['too-wide', [1, 0, 0, 0], 'badvec4'],
  ];
  for (const [label, wrongVector, scope] of malformed) {
    runBranch(label, (local) => {
      const org = makeOrg({ status, embed: () => wrap(wrongVector) });
      const a = seedCandidate(b.store, seq, { candidateId: scope + '-a', canonicalKey: scope + ':a', data: { text, kind: 'fact', scope, environment: 'ci' } });
      const near = seedCandidate(b.store, seq, { candidateId: scope + '-b', canonicalKey: scope + ':b', data: { text: text + '.', kind: 'fact', scope, environment: 'ci' } });
      const callsBefore = counter.count;
      const ra = org.organizeCandidate(a.candidateId);
      expect(local, ra.status === 'dormant', label + ': malformed vector is not a semantic match (status ' + ra.status + ')');
      expect(local, ra.nodeId === 'auto:' + a.candidateId, label + ': malformed vector still creates its own candidate node (' + ra.nodeId + ')');
      expect(local, counter.count === callsBefore + 1, label + ': threshold provider still runs for the first candidate');
      expect(local, b.graph.getNode('auto:' + a.candidateId)?.state === 'candidate', label + ': new node stays candidate');
      const rn = org.organizeCandidate(near.candidateId);
      expect(local, rn.status === 'dormant', label + ': must fall back to exact-only, not merge (status ' + rn.status + ')');
      expect(local, rn.decision === 'dormant', label + ': decision must be dormant (got ' + rn.decision + ')');
      expect(local, rn.nodeId === 'auto:' + near.candidateId, label + ': near candidate gets its own node (' + rn.nodeId + ')');
      expect(local, rn.nodeId !== ra.nodeId, label + ': candidates must not share a representative');
      expect(local, counter.count === callsBefore + 2, label + ': threshold provider still runs normally (count ' + counter.count + ')');
      expect(local, typeof rn.nodeId === 'string' && b.graph.getNode(rn.nodeId)?.state === 'candidate', label + ': new node stays candidate');
      expect(local, b.store.get(`SELECT COUNT(*) AS n FROM ${LEDGER} WHERE candidate_id = ? AND status = 'duplicate'`, near.candidateId).n === 0, label + ': no duplicate ledger row');
      expect(local, b.store.get(`SELECT COUNT(*) AS n FROM ${AUDIT} WHERE candidate_id = ? AND action = 'dedupe.evidence'`, near.candidateId).n === 0, label + ': no dedupe.evidence audit');
      expect(local, b.store.get(`SELECT COUNT(*) AS n FROM ${LEDGER} WHERE candidate_id = ? AND status = 'dormant'`, near.candidateId).n === 1, label + ': dormant ledger row exists');
    });
  }

  // The existing-side embedding is validated too: candidate vector is valid (length 2), existing is length 3.
  runBranch('existing-side', (local) => {
    const existingText = 'Representative text with valid embedding at organize time';
    const normalizedExistingText = existingText.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
    let sawNormalizedExisting = false;
    const validOrg = makeOrg({ status, embed: () => wrap([1, 0]) });
    const existing = seedCandidate(b.store, seq, { candidateId: 'bad-existing-a', canonicalKey: 'bad-existing:a', data: { text: existingText, kind: 'fact', scope: 'bad-existing', environment: 'ci' } });
    const candidate = seedCandidate(b.store, seq, { candidateId: 'bad-existing-b', canonicalKey: 'bad-existing:b', data: { text: existingText + '.', kind: 'fact', scope: 'bad-existing', environment: 'ci' } });
    const callsBefore = counter.count;
    const re = validOrg.organizeCandidate(existing.candidateId);
    expect(local, re.status === 'dormant', 'first candidate is dormant');
    expect(local, counter.count === callsBefore + 1, 'first candidate threshold count');
    const invalidExistingOrg = makeOrg({
      status,
      embed: (value) => {
        if (value === normalizedExistingText) { sawNormalizedExisting = true; return wrap([1, 0, 0]); }
        return wrap([1, 0]);
      },
    });
    const rc = invalidExistingOrg.organizeCandidate(candidate.candidateId);
    expect(local, sawNormalizedExisting, 'existing embedding lookup must match the normalized stored text');
    expect(local, rc.status === 'dormant', 'existing vector length mismatch falls back to exact-only (status ' + rc.status + ')');
    expect(local, rc.nodeId === 'auto:' + candidate.candidateId, 'near candidate gets its own node');
    expect(local, counter.count === callsBefore + 2, 'threshold provider still runs for near candidate');
    expect(local, typeof rc.nodeId === 'string' && b.graph.getNode(rc.nodeId)?.state === 'candidate', 'new node stays candidate');
    expect(local, b.store.get(`SELECT COUNT(*) AS n FROM ${AUDIT} WHERE candidate_id = ? AND action = 'dedupe.evidence'`, candidate.candidateId).n === 0, 'no dedupe.evidence audit');
  });

  // Positive control: a TypedArray view of the declared dimension is accepted and merges semantically.
  runBranch('typed-array-positive', (local) => {
    const typedOrg = makeOrg({ status, embed: () => wrap(new Float32Array([1, 0])) });
    const ta = seedCandidate(b.store, seq, { candidateId: 'typed-array-a', canonicalKey: 'typed-array:a', data: { text: 'User keeps Float32Array embeddings', kind: 'fact', scope: 'typed-array', environment: 'ci' } });
    const tb = seedCandidate(b.store, seq, { candidateId: 'typed-array-b', canonicalKey: 'typed-array:b', data: { text: 'User keeps Float32Array embeddings.', kind: 'fact', scope: 'typed-array', environment: 'ci' } });
    const callsBefore = counter.count;
    const rta = typedOrg.organizeCandidate(ta.candidateId);
    expect(local, rta.status === 'dormant', 'TypedArray first candidate is dormant (status ' + rta.status + ')');
    expect(local, counter.count === callsBefore + 1, 'first TypedArray candidate calls threshold once');
    const rtb = typedOrg.organizeCandidate(tb.candidateId);
    expect(local, rtb.status === 'duplicate', 'TypedArray vector of declared dimension merges semantically (status ' + rtb.status + ')');
    expect(local, rtb.duplicateKind === 'semantic', 'merge is semantic');
    expect(local, rtb.duplicateOf === rta.nodeId, 'representative is the first candidate');
    expect(local, counter.count === callsBefore + 1, 'semantic merge does not call threshold');
    expect(local, b.graph.getNode('auto:typed-array-b') === undefined, 'merged candidate creates no node');
  });

  // Negative control: a plain object with a length property is not an array/view and stays exact-only.
  runBranch('plain-object-negative', (local) => {
    const plainOrg = makeOrg({ status, embed: () => wrap({ 0: 1, 1: 0, length: 2 }) });
    const pa = seedCandidate(b.store, seq, { candidateId: 'plain-object-a', canonicalKey: 'plain-object:a', data: { text: 'User keeps plain object embeddings', kind: 'fact', scope: 'plain-object', environment: 'ci' } });
    const pb = seedCandidate(b.store, seq, { candidateId: 'plain-object-b', canonicalKey: 'plain-object:b', data: { text: 'User keeps plain object embeddings.', kind: 'fact', scope: 'plain-object', environment: 'ci' } });
    const callsBefore = counter.count;
    const rpa = plainOrg.organizeCandidate(pa.candidateId);
    expect(local, rpa.status === 'dormant' && rpa.nodeId === 'auto:' + pa.candidateId, 'plain object first candidate is a new dormant node');
    expect(local, counter.count === callsBefore + 1, 'plain object first candidate calls threshold');
    const rpb = plainOrg.organizeCandidate(pb.candidateId);
    expect(local, rpb.status === 'dormant' && rpb.nodeId === 'auto:' + pb.candidateId, 'plain object vector is not a semantic match');
    expect(local, counter.count === callsBefore + 2, 'plain object second candidate calls threshold');
    expect(local, b.store.get(`SELECT COUNT(*) AS n FROM ${AUDIT} WHERE candidate_id = ? AND action = 'dedupe.evidence'`, pb.candidateId).n === 0, 'plain object does not emit dedupe.evidence');
  });

  assert.deepEqual(failures, [], 'malformed/non-view embeddings must stay exact-only: ' + failures.join(' || '));
});

test('semantic dedupe picks the highest-similarity live representative deterministically', async (t) => {
  const counter = { count: 0 };
  const b = await boot(t, { graphConfig: { thresholdProvider: makeProvider(counter), policyVersion: 'm4s2-policy-v1' } });
  const seq = { value: 0 };
  const base = { kind: 'fact', scope: 'nearest', environment: 'ci' };
  const a0 = seedCandidate(b.store, seq, { candidateId: 'nearest-0', canonicalKey: 'nearest:key:0', data: { ...base, text: 'The user prefers green tea in the morning' } });
  const a1 = seedCandidate(b.store, seq, { candidateId: 'nearest-1', canonicalKey: 'nearest:key:1', data: { ...base, text: 'user prefers green tea in the morning' } });
  const query = seedCandidate(b.store, seq, { candidateId: 'nearest-q', canonicalKey: 'nearest:key:q', data: { ...base, text: 'user prefers green tea in the morning' } });
  const r0 = b.organizer.organizeCandidate(a0.candidateId);
  assert.equal(r0.status, 'dormant');
  const r1 = b.organizer.organizeCandidate(a1.candidateId);
  assert.equal(r1.status, 'dormant', 'the two representatives are below threshold to each other');
  assert.notEqual(r1.nodeId, r0.nodeId);
  const callsBefore = counter.count;
  const rq = b.organizer.organizeCandidate(query.candidateId);
  assert.equal(rq.status, 'duplicate'); assert.equal(rq.duplicateKind, 'semantic'); assert.equal(rq.similarity, 1);
  assert.equal(rq.duplicateOf, r1.nodeId, 'exact-text representative wins over the lower-similarity one');
  assert.equal(counter.count, callsBefore);
  assert.equal(b.store.get(`SELECT COUNT(*) AS n FROM ${LEDGER} WHERE is_fact = 1`).n, 2);
  assert.equal(b.store.get(`SELECT COUNT(*) AS n FROM gam_nodes`).n, 2);
});
