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
import { ViewApi, viewApiPlugin, VIEW_API_SERVICE, ViewApiError } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7-view-'));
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
  await kernel.plugin(viewApiPlugin).whenReady();
  return { kernel, root, memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), writeGate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'), graph: kernel.ctx.get('gamGraph'), switches: kernel.ctx.get('featureSwitches'), views: kernel.ctx.get(VIEW_API_SERVICE) };
}
function vErr(code) { return (error) => error instanceof ViewApiError && error.code === code; }
function move(b, node, toState) { return b.writeGate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState, actor: 'view-test' }); }
async function fixture(b) {
  const active = b.memory.capture({ text: 'Memory active body unique', title: 'Active Memory', theme: 'storage' });
  const am = move(b, active, 'active');
  const mc = b.memory.capture({ text: 'Memory candidate review me', title: 'Candidate Memory' });
  const ec = b.experience.capture({ text: 'Experience candidate review me', title: 'Candidate Experience', conditions: ['windows'], tags: ['review'] });
  const ev = b.experience.capture({ text: 'Experience verified review me', title: 'Verified Experience', conditions: ['node'] });
  const verified = move(b, ev, 'verified');
  const sd = b.skill.draft({ name: 'Draft Skill', description: 'Skill review draft', body: '## Steps\nDraft body.', tags: ['ui'] });
  const sa = b.skill.draft({ name: 'Active Skill', description: 'Active skill', body: '## Use\nActive body.' });
  const activeSkill = b.skill.activate({ nodeId: sa.id, expectedRevision: sa.revision, reviewer: 'view-test' });
  b.graph.addEdge({ fromId: am.id, relation: 'related-to', toId: ec.id, actor: 'view-test' });
  return { am, mc, ec, verified, sd, activeSkill };
}

test('overview, starMap and knowledgeTree are consistent read-only DTOs with all states, shapes and themes', async (t) => {
  const b = await boot(t); await fixture(b);
  const before = { nodes: b.graph.listNodes({}).length, edges: b.graph.listEdges({}).length, runs: b.governance.listRuns({}).length, outbox: b.graph.listOutbox({}).length };
  const ov = b.views.overview();
  assert.equal(ov.totalNodes, 6); assert.equal(ov.byType['memory.fact'], 2); assert.equal(ov.byType['experience.lesson'], 2); assert.equal(ov.byType['skill.entry'], 2);
  assert.equal(ov.byState.candidate, 2); assert.equal(ov.byState.draft, 1); assert.equal(ov.byState.active, 2); assert.equal(ov.byState.verified, 1); assert.equal(ov.totalEdges, 1);
  const map = b.views.starMap();
  assert.equal(map.root.shape, 'icosahedron'); assert.equal(map.nodes.length, 6); assert.equal(map.edges.length, 1);
  assert.equal(map.nodes.find((n) => n.typeId === 'memory.fact').shape, 'octahedron');
  assert.equal(map.nodes.find((n) => n.typeId === 'experience.lesson').shape, 'cube');
  assert.equal(map.nodes.find((n) => n.typeId === 'skill.entry').shape, 'icosahedron');
  assert.ok(map.themes.find((th) => th.theme === 'storage' && th.shape === 'dodecahedron' && th.count === 1));
  assert.ok(map.themes.find((th) => th.theme === null && th.label === 'Uncategorized'));
  assert.equal(map.nodes.some((n) => 'data' in n), false);
  const tree = b.views.knowledgeTree();
  const storage = tree.themes.find((th) => th.theme === 'storage'); assert.equal(storage.count, 1);
  assert.equal(storage.children[0].typeId, 'memory.fact'); assert.equal(storage.children[0].nodes[0].title, 'Active Memory');
  const after = { nodes: b.graph.listNodes({}).length, edges: b.graph.listEdges({}).length, runs: b.governance.listRuns({}).length, outbox: b.graph.listOutbox({}).length };
  assert.deepEqual(after, before);
});

test('inbox returns only pending work with action hints and honors limit/state boundaries', async (t) => {
  const b = await boot(t); await fixture(b);
  const inbox = b.views.inbox();
  assert.equal(inbox.total, 4);
  const byId = new Map(inbox.items.map((item) => [item.id, item]));
  const ids = new Set(inbox.items.map((item) => item.id));
  assert.equal(ids.has('does-not-exist'), false);
  const memoryCandidate = inbox.items.find((item) => item.typeId === 'memory.fact' && item.state === 'candidate');
  const expVerified = inbox.items.find((item) => item.typeId === 'experience.lesson' && item.state === 'verified');
  const skillDraft = inbox.items.find((item) => item.typeId === 'skill.entry' && item.state === 'draft');
  assert.ok(memoryCandidate && memoryCandidate.actions.includes('promote'));
  assert.ok(expVerified && expVerified.actions.includes('activate'));
  assert.ok(skillDraft && skillDraft.actions.length === 0, 'the inbox lists skill drafts but exposes no skill commands; review happens in the skill studio');
  assert.equal(inbox.items.some((item) => item.state === 'active'), false);
  assert.ok(inbox.items.every((item) => typeof item.excerpt === 'string'));
  assert.equal(b.views.inbox({ limit: 2 }).items.length, 2);
  assert.throws(() => b.views.inbox({ limit: 0 }), vErr('VIEW_INVALID'));
  assert.throws(() => b.views.inbox({ bogus: true }), vErr('VIEW_INVALID'));
  assert.equal(b.views.overview().byState.candidate, 2, 'inbox read did not mutate');
});

test('inbox experience directory projects every experience state with source options and governance counts', async (t) => {
  const b = await boot(t); await fixture(b);
  const lesson = b.experience.capture({ text: 'Active lesson used for feedback', title: 'Active Experience', theme: 'storage' });
  const s1 = b.experience.addSource({ kind: 'conversation', uri: 'session://view-a', title: 'First run' });
  const s2 = b.experience.addSource({ kind: 'doc', uri: 'doc://view-b' });
  b.experience.attachEvidence({ nodeId: lesson.id, sourceId: s1.id, stance: 'supports', excerpt: 'worked once' });
  b.experience.attachEvidence({ nodeId: lesson.id, sourceId: s2.id, stance: 'supports' });
  b.experience.recordOutcome({ nodeId: lesson.id, outcome: 'helped', note: 'observed in use' });
  const verified = b.experience.verify({ nodeId: lesson.id, expectedRevision: 1 });
  const activated = b.experience.activate({ nodeId: lesson.id, expectedRevision: verified.revision });
  const inbox = b.views.inbox();
  assert.equal(inbox.total, 4, 'pending list still excludes the now active lesson');
  assert.equal(inbox.experience.total, 3, 'directory includes candidate, verified and active experience');
  assert.deepEqual(inbox.experience.items.map((item) => item.state).sort(), ['active', 'candidate', 'verified']);
  const active = inbox.experience.items.find((item) => item.id === lesson.id);
  assert.deepEqual(Object.keys(active).sort(), ['evidence', 'evidenceCount', 'excerpt', 'feedback', 'feedbackCount', 'id', 'lastOutcome', 'revision', 'state', 'theme', 'themeId', 'title', 'updatedAt']);
  assert.equal(active.revision, activated.revision); assert.match(active.themeId, /^theme-[0-9a-f]{12}$/); assert.equal(active.themeId, b.views.starMap().nodes.find((n) => n.id === active.id).themeId); assert.equal(active.evidenceCount, 2); assert.equal(active.feedbackCount, 1); assert.equal(active.lastOutcome, 'helped');
  // Experience source order is a non-semantic directory list (the contract defines fields, not ordering):
  // compare as a set by unique id after sorting both sides, so same-millisecond createdAt values cannot flake.
  const sourceOrder = (left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  const sourceSummary = (source) => ({ id: source.id, kind: source.kind, uri: source.uri, title: source.title });
  assert.deepEqual(inbox.experience.sources.map(sourceSummary).sort(sourceOrder), [{ id: s1.id, kind: 'conversation', uri: 'session://view-a', title: 'First run' }, { id: s2.id, kind: 'doc', uri: 'doc://view-b', title: null }].sort(sourceOrder));
  assert.equal(active.excerpt, 'Active lesson used for feedback');
  assert.deepEqual(active.evidence.map((e) => ({ sourceId: e.sourceId, stance: e.stance, excerpt: e.excerpt, independenceKey: e.independenceKey, actor: e.actor })), [
    { sourceId: s1.id, stance: 'supports', excerpt: 'worked once', independenceKey: s1.id, actor: null },
    { sourceId: s2.id, stance: 'supports', excerpt: null, independenceKey: s2.id, actor: null },
  ]);
  assert.ok(active.evidence.every((e) => typeof e.id === 'string' && e.createdAt));
  assert.deepEqual(active.feedback.map((f) => ({ outcome: f.outcome, note: f.note, actor: f.actor })), [{ outcome: 'helped', note: 'observed in use', actor: null }]);
  assert.equal(JSON.stringify(b.views.inbox().items).includes('worked once'), false, 'pending cards only carry bounded excerpts');
  const limited = b.views.inbox({ limit: 1 });
  assert.equal(limited.experience.total, 3); assert.equal(limited.experience.items.length, 1); assert.equal(limited.experience.sources.length, 2);
  const before = JSON.stringify([b.graph.listNodes({}), b.governance.listEvidence({}), b.governance.listFeedback({}), b.governance.listSources({})]);
  const again = b.views.inbox(); const firstExp = again.experience.items[0]; firstExp.title = 'hacked'; firstExp.evidence[0].excerpt = 'hacked'; firstExp.feedback.push({ outcome: 'hurt' }); again.experience.sources.length = 0; again.items.length = 0;
  assert.equal(JSON.stringify([b.graph.listNodes({}), b.governance.listEvidence({}), b.governance.listFeedback({}), b.governance.listSources({})]), before);
  const reread = b.views.inbox(); assert.equal(reread.experience.items.some((item) => item.title === 'hacked'), false); assert.equal(JSON.stringify(reread).includes('hacked'), false);
});

test('skillManager lists skill states/actions without body and runtimeTrace/controls are read-only', async (t) => {
  const b = await boot(t); await fixture(b);
  const skills = b.views.skillManager();
  assert.equal(skills.total, 2);
  const draft = skills.items.find((item) => item.state === 'draft'); const active = skills.items.find((item) => item.state === 'active');
  assert.equal(draft.name, 'Draft Skill'); assert.deepEqual(draft.actions, ['activate', 'revise', 'retire']);
  assert.equal(typeof draft.ageDays, 'number'); assert.equal(draft.ageDays >= 0, true, 'draft age is derived from updatedAt and the injected clock');
  assert.equal(draft.staleAdvice === null || (draft.staleAdvice.action === 'retire' && draft.staleAdvice.reason === 'draft-stale'), true);
  assert.equal(active.ageDays, null); assert.equal(active.staleAdvice, null, 'non-draft skills never carry a stale suggestion');
  const stale = b.views.skillManager({ staleDays: 1 }); const staleDraft = stale.items.find((item) => item.state === 'draft');
  assert.equal(staleDraft.ageDays !== null, true); if (staleDraft.ageDays >= 1) assert.deepEqual(staleDraft.staleAdvice, { action: 'retire', reason: 'draft-stale', thresholdDays: 1, ageDays: staleDraft.ageDays });
  for (const badStale of [0, -1, 1.5, '30', 3651, null, {}, NaN, true]) assert.throws(() => b.views.skillManager({ staleDays: badStale }), vErr('VIEW_INVALID'));
  assert.doesNotThrow(() => b.views.skillManager({ staleDays: 1 })); assert.doesNotThrow(() => b.views.skillManager({ staleDays: 3650 }));
  assert.ok(active.actions.includes('deprecate') && active.actions.includes('revise'));
  assert.equal(skills.items.some((item) => 'body' in item), false);
  b.governance.startRun({ id: 'run-1', kind: 'test', cursorBefore: { n: 1 } });
  b.governance.finishRun({ id: 'run-1', status: 'succeeded', cursorAfter: { n: 2 }, stats: { ok: 1 } });
  b.governance.startRun({ id: 'run-2', kind: 'test', cursorBefore: null });
  b.governance.finishRun({ id: 'run-2', status: 'succeeded', cursorAfter: null, stats: {} });
  const trace = b.views.runtimeTrace({ limit: 2 });
  assert.equal(trace.runs.length, 2); assert.equal(trace.runs[0].id, 'run-2'); assert.ok(trace.outbox.length <= 2);
  assert.ok(trace.outbox.every((row) => typeof row.eventType === 'string' && row.createdAt));
  assert.deepEqual(trace.totals, { runs: 2, outbox: trace.totals.outbox, pendingOutbox: trace.totals.pendingOutbox });
  assert.equal(trace.totals.outbox, b.graph.listOutbox({}).length); assert.equal(trace.totals.pendingOutbox, b.graph.listOutbox({}).filter((row) => row.processedAt == null).length);
  assert.equal(b.views.runtimeTrace({ limit: 1 }).totals.runs, 2, 'totals count before limiting');
  const controls = b.views.controls();
  assert.ok(controls.switches.some((sw) => sw.id === 'memory.pack')); assert.equal(controls.enabled + controls.disabled, controls.switches.length);
  for (const sw of controls.switches) { assert.equal(typeof sw.effect.frontend, 'string'); assert.equal(typeof sw.effect.backend, 'string'); }
  assert.ok(controls.switches.find((sw) => sw.id === 'memory.pack').effect.frontend.includes('memory.pack'));
  assert.equal(JSON.stringify(controls).includes('body'), false);
  const before = JSON.stringify([b.graph.listNodes({}), b.graph.listEdges({}), b.governance.listRuns({})]);
  b.views.starMap(); b.views.knowledgeTree(); b.views.inbox(); b.views.skillManager(); b.views.runtimeTrace(); b.views.controls(); b.views.overview();
  assert.equal(JSON.stringify([b.graph.listNodes({}), b.graph.listEdges({}), b.governance.listRuns({})]), before);
});

test('getView validates names/options and dispatches the same DTOs', async (t) => {
  const b = await boot(t); await fixture(b);
  const direct = b.views.inbox(); const viaGetView = b.views.getView('inbox');
  assert.deepEqual(viaGetView.items, direct.items); assert.equal(viaGetView.total, direct.total);
  assert.equal(b.views.getView('overview').totalNodes, 6);
  assert.throws(() => b.views.getView('nope'), vErr('VIEW_UNKNOWN'));
  assert.throws(() => b.views.getView('nope', {}), vErr('VIEW_UNKNOWN'));
  assert.throws(() => b.views.getView('inbox', { limit: '2' }), vErr('VIEW_INVALID'));
  assert.throws(() => b.views.inbox({ state: 'candidate' }), vErr('VIEW_INVALID'));
});

test('skillManager nodeId returns read-only detail metadata, history, reviews and draft revise without body', async (t) => {
  const b = await boot(t);
  const sd = b.skill.draft({ name: 'Reviewable Skill', description: 'Detail contract', whenToUse: 'When a skill needs review', tags: ['ui', 'detail'], body: '## Steps\nDETAIL_SECRET_BODY', userInvocable: false });
  const active = b.skill.activate({ nodeId: sd.id, expectedRevision: sd.revision, reviewer: 'detail-reviewer' });
  assert.deepEqual(sd.actions, undefined);
  const list = b.views.skillManager(); assert.equal(Object.hasOwn(list, 'detail'), false); assert.equal(list.items.some((item) => Object.hasOwn(item, 'body')), false);
  const result = b.views.skillManager({ nodeId: sd.id });
  assert.equal(result.total, 1); assert.equal(result.detail.id, sd.id); assert.equal(result.detail.state, 'active'); assert.equal(result.detail.revision, active.revision);
  assert.equal(result.detail.whenToUse, 'When a skill needs review'); assert.deepEqual(result.detail.tags, ['ui', 'detail']); assert.equal(result.detail.userInvocable, false); assert.equal(result.detail.disableModelInvocation, null);
  assert.ok(result.detail.files.every((file) => ['document', 'script', 'reference', 'other'].includes(file.role)));
  assert.equal(result.detail.body, undefined, 'detail metadata never carries body'); assert.equal(JSON.stringify(result).includes('DETAIL_SECRET_BODY'), false);
  assert.equal(result.detail.ageDays, null); assert.equal(result.detail.staleAdvice, null, 'active detail stays free of stale advice');
  assert.ok(result.detail.actions.includes('revise')); assert.ok(result.detail.actions.includes('deprecate')); assert.ok(result.detail.history.length >= 2); assert.equal(result.detail.reviews.length, 1); assert.equal(result.detail.reviews[0].reviewer, 'detail-reviewer'); assert.equal(result.detail.reviews[0].decision, 'approve');
  const manifestFile = result.detail.files.find((file) => file.path === 'SKILL.md'); assert.ok(manifestFile); assert.equal(manifestFile.role, 'document'); assert.equal(list.items[0].files[0].role, 'document');
  result.detail.history.length = 0; result.detail.reviews.length = 0; const again = b.views.skillManager({ nodeId: sd.id }); assert.ok(again.detail.history.length >= 2); assert.equal(again.detail.reviews.length, 1);
  const draft = b.skill.draft({ name: 'Draft Revise', description: 'draft editable', body: 'draft body' }); assert.deepEqual(b.views.skillManager({ nodeId: draft.id }).detail.actions, ['activate', 'revise', 'retire']);
  const draftDetail = b.views.skillManager({ nodeId: draft.id }).detail; assert.deepEqual(draftDetail.actions, ['activate', 'revise', 'retire']);
  assert.equal(draftDetail.ageDays, 0); assert.equal(draftDetail.staleAdvice, null);
  assert.throws(() => b.views.skillManager({ nodeId: 'missing-skill' }), vErr('VIEW_NOT_FOUND'));
  for (const bad of ['', '   ', 1, null, {}, []]) assert.throws(() => b.views.skillManager({ nodeId: bad }), vErr('VIEW_INVALID'));
});

test('knowledgeTree nodeId adds readonly node detail, whitelisted data and incoming/outgoing relations', async (t) => {
  const b = await boot(t); const f = await fixture(b);
  const list = b.views.knowledgeTree();
  assert.equal(list.totalThemes, list.themes.length); assert.equal(list.totalNodes, 6); assert.equal(list.totalEdges, 1);
  assert.equal(list.edges.length, 1); assert.equal(list.edges[0].fromId, f.am.id); assert.equal(list.edges[0].toId, f.ec.id);
  assert.equal(Object.hasOwn(list, 'detail'), false);
  const detail = b.views.knowledgeTree({ nodeId: f.am.id });
  assert.equal(detail.detail.id, f.am.id); assert.equal(detail.detail.typeId, 'memory.fact'); assert.equal(detail.detail.shape, 'octahedron');
  assert.equal(detail.detail.theme, 'storage'); assert.equal(detail.detail.title, 'Active Memory');
  assert.equal(detail.detail.data.text, 'Memory active body unique'); assert.equal(detail.detail.data.title, 'Active Memory');
  assert.equal(detail.detail.data.body, undefined);
  assert.equal(detail.detail.relations.length, 1); assert.equal(detail.detail.relations[0].direction, 'outgoing');
  assert.equal(detail.detail.relations[0].relation, 'related-to'); assert.equal(detail.detail.relations[0].peer.id, f.ec.id);
  assert.equal(detail.detail.relations[0].peer.title, 'Candidate Experience'); assert.equal(detail.detail.relations[0].peer.typeId, 'experience.lesson');
  const incoming = b.views.knowledgeTree({ nodeId: f.ec.id }).detail.relations;
  assert.equal(incoming.length, 1); assert.equal(incoming[0].direction, 'incoming'); assert.equal(incoming[0].peer.id, f.am.id);
  const noRel = b.views.knowledgeTree({ nodeId: f.verified.id }).detail.relations; assert.deepEqual(noRel, []);
  const skill = b.views.knowledgeTree({ nodeId: f.sd.id });
  assert.equal(skill.detail.shape, 'icosahedron'); assert.equal(skill.detail.data.description, 'Skill review draft');
  assert.equal(Object.hasOwn(skill.detail.data, 'body'), false); assert.equal(JSON.stringify(skill).includes('Draft body.'), false);
  const snapshot = JSON.stringify([b.graph.listNodes({}), b.graph.listEdges({}), b.governance.listEvidence({})]);
  detail.detail.data.text = 'hacked'; detail.detail.relations.length = 0; list.edges.length = 0;
  assert.equal(JSON.stringify([b.graph.listNodes({}), b.graph.listEdges({}), b.governance.listEvidence({})]), snapshot);
  assert.equal(b.views.knowledgeTree({ nodeId: f.am.id }).detail.data.text, 'Memory active body unique');
  assert.throws(() => b.views.knowledgeTree({ nodeId: 'missing-node' }), vErr('VIEW_NOT_FOUND'));
  for (const bad of ['', '   ', 1, null, {}, []]) assert.throws(() => b.views.knowledgeTree({ nodeId: bad }), vErr('VIEW_INVALID'));
  assert.throws(() => b.views.knowledgeTree({ bogus: true }), vErr('VIEW_INVALID'));
  assert.equal(b.views.knowledgeTree().detail, undefined);
});

test('M7 rule.directive has its own rule label, existing octahedron shape, draft inbox actions and closed detail fields', () => {
  const rule = {
    id: 'rule-m7', typeId: 'rule.directive', schemaVersion: 1, state: 'draft', revision: 1,
    data: { title: '回答格式', text: '用户明确要求：只要发现错误，就必须立即纠正。', scope: 'project', environment: 'production', validFrom: '2026-12-26T00:00:00Z', validUntil: '2027-12-26T00:00:00Z', conditional: true },
    createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z',
  };
  const api = new ViewApi({
    graph: { listNodes: () => [rule], listEdges: () => [], listOutbox: () => [] },
    governance: { listRuns: () => [], listEvidence: () => [], listFeedback: () => [], listSources: () => [] },
    switches: { snapshot: () => [] }, now: () => 0,
  });
  const map = api.starMap();
  assert.equal(map.nodes.length, 1);
  assert.equal(map.nodes[0].typeId, 'rule.directive');
  assert.equal(map.nodes[0].shape, 'octahedron');
  assert.equal(map.nodes[0].theme, null, 'rule schema has no memory theme field');
  const tree = api.knowledgeTree();
  const child = tree.themes[0].children[0];
  assert.deepEqual({ typeId: child.typeId, label: child.label, shape: child.shape, count: child.count }, { typeId: 'rule.directive', label: 'rule', shape: 'octahedron', count: 1 });
  const detail = api.knowledgeTree({ nodeId: 'rule-m7' }).detail;
  assert.equal(detail.shape, 'octahedron');
  assert.deepEqual(detail.data, rule.data);
  assert.equal(Object.hasOwn(detail.data, 'kind'), false);
  const inbox = api.inbox();
  assert.equal(inbox.total, 1);
  assert.equal(inbox.items[0].id, 'rule-m7');
  assert.equal(inbox.items[0].typeId, 'rule.directive');
  assert.equal(inbox.items[0].state, 'draft');
  assert.deepEqual(inbox.items[0].actions, ['activate', 'retire']);
  inbox.items[0].actions.push('tampered');
  assert.deepEqual(api.inbox().items[0].actions, ['activate', 'retire'], 'action arrays stay fresh');
  rule.state = 'active';
  assert.equal(api.inbox().total, 0, 'only draft rules are pending inbox review');
});
