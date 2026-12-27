// plan: K7a view-api adversarial tests. Read-only against src. Stubs pin exact DTO keys,
// ordering/limit bounds, every state, unknown types, theme buckets, zero-node edges, read-once
// option snapshots, getView dispatch/unknown names and mutation isolation against a live kernel.
// [REGRESSION] locks the __proto__/constructor count hardening and fresh actions arrays.
// [DEFECT] marks a confirmed contract gap; it stays red until src or the contract is fixed.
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
import { ViewApi, ViewApiError, viewApiPlugin, VIEW_API_SERVICE } from '../src/index.js';

const FIXED_NOW = Date.UTC(2026, 11, 23, 0, 0, 0);
const ISO = new Date(FIXED_NOW).toISOString();
const VIEWS = ['overview', 'starMap', 'knowledgeTree', 'inbox', 'skillManager', 'runtimeTrace', 'controls', 'home'];
const vErr = (code) => (error) => error instanceof ViewApiError && error.code === code;
const keys = (object) => Object.keys(object).sort();

const OVERVIEW_KEYS = ['byState', 'byTheme', 'byType', 'generatedAt', 'totalEdges', 'totalNodes', 'totalOutbox'];
const STARMAP_KEYS = ['edges', 'generatedAt', 'nodes', 'root', 'themes'];
const ROOT_KEYS = ['id', 'shape', 'title'];
const STAR_NODE_KEYS = ['id', 'revision', 'schemaVersion', 'shape', 'state', 'theme', 'themeId', 'title', 'typeId', 'updatedAt'];
const STAR_THEME_KEYS = ['count', 'id', 'label', 'shape', 'theme'];
const STAR_EDGE_KEYS = ['fromId', 'id', 'relation', 'toId'];
const TREE_KEYS = ['edges', 'generatedAt', 'themes', 'totalEdges', 'totalNodes', 'totalThemes'];
const TREE_THEME_KEYS = ['children', 'count', 'label', 'theme', 'themeId'];
const TREE_CHILD_KEYS = ['count', 'label', 'nodes', 'shape', 'typeId'];
const TREE_NODE_KEYS = ['id', 'revision', 'state', 'title'];
const INBOX_KEYS = ['experience', 'generatedAt', 'items', 'rules', 'total'];
const INBOX_ITEM_KEYS = ['actions', 'excerpt', 'id', 'revision', 'state', 'theme', 'themeId', 'title', 'typeId', 'updatedAt'];
const SKILL_KEYS = ['generatedAt', 'items', 'total'];
const SKILL_ITEM_KEYS = ['actions', 'ageDays', 'description', 'files', 'id', 'name', 'revHash', 'revision', 'staleAdvice', 'state', 'tags', 'updatedAt'];
const SKILL_FILE_KEYS = ['path', 'role', 'sha256', 'size'];
const TRACE_KEYS = ['generatedAt', 'outbox', 'runs', 'totals'];
const RUN_KEYS = ['cursorAfter', 'cursorBefore', 'endedAt', 'error', 'id', 'kind', 'startedAt', 'stats', 'status'];
const OUTBOX_ROW_KEYS = ['createdAt', 'eventType', 'id', 'payload', 'processedAt', 'revision', 'subjectId'];
const CONTROLS_KEYS = ['disabled', 'enabled', 'generatedAt', 'switches'];
const CONTROL_SWITCH_KEYS = ['default', 'dependsOn', 'effect', 'enabled', 'id', 'override', 'owner', 'title'];

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
function makeNode(overrides = {}) {
  const { theme, data: rawData, ...rest } = overrides;
  const base = { id: 'node-1', typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: '2026-12-20T00:00:00.000Z' };
  const data = rawData === undefined ? { title: 'Node title', text: 'Node body' } : rawData;
  return { ...base, ...rest, data: theme === undefined ? data : { ...data, theme } };
}
function makeEnv(fixture = {}) {
  const nodes = deepFreeze(fixture.nodes ?? []);
  const edges = deepFreeze(fixture.edges ?? []);
  const outbox = deepFreeze(fixture.outbox ?? []);
  const runs = deepFreeze(fixture.runs ?? []);
  const switches = deepFreeze(fixture.switches ?? []);
  const calls = { listNodes: 0, listEdges: 0, listOutbox: 0, listRuns: 0, snapshot: 0, now: 0 };
  const args = { listNodes: [], listEdges: [], listOutbox: [], listRuns: [] };
  const graph = {
    listNodes(options) { calls.listNodes += 1; args.listNodes.push(options); return nodes; },
    listEdges(options) { calls.listEdges += 1; args.listEdges.push(options); return edges; },
    listOutbox(options) { calls.listOutbox += 1; args.listOutbox.push(options); return outbox; },
  };
  const governance = { listRuns(options) { calls.listRuns += 1; args.listRuns.push(options); return runs; } };
  const switchHub = { snapshot() { calls.snapshot += 1; return switches; } };
  const api = new ViewApi({ graph, governance, switches: switchHub, now: () => { calls.now += 1; return FIXED_NOW; } });
  const resetCalls = () => {
    for (const key of Object.keys(calls)) calls[key] = 0;
    for (const list of Object.values(args)) list.length = 0;
  };
  return { api, calls, args, resetCalls };
}

function richFixture() {
  const longLine = 'L'.repeat(100);
  return {
    nodes: [
      makeNode({ id: 'mem-1', typeId: 'memory.fact', state: 'candidate', theme: 'work', revision: 2,
        data: { title: 'Memory One', text: 'A'.repeat(240) + 'MEM_SECRET_TAIL' }, updatedAt: '2026-12-20T00:00:00.000Z' }),
      makeNode({ id: 'exp-1', typeId: 'experience.lesson', state: 'verified', theme: null,
        data: { text: 'Experience first line\r\nEXPERIENCE_SECRET_TAIL' }, updatedAt: '2026-12-22T00:00:00.000Z' }),
      makeNode({ id: 'skill-1', typeId: 'skill.entry', state: 'draft', theme: null,
        data: { name: 'Skill One', title: 'Skill title ignored', body: 'SKILL_SECRET_BODY', description: 'Skill description one',
          tags: ['ui', 'k7'], revHash: 'rev-hash-1',
          files: [{ path: 'SKILL.md', sha256: 'sha-1', size: 42, content: 'FILE_SECRET_CONTENT' }] },
        updatedAt: '2026-12-21T00:00:00.000Z' }),
      makeNode({ id: 'odd-1', typeId: 'custom.type', state: 'custom-state', theme: 'odd-theme', data: {}, updatedAt: null }),
      makeNode({ id: 'mem-2', typeId: 'memory.fact', state: 'active', theme: 'work', data: { text: longLine }, updatedAt: '2026-12-19T00:00:00.000Z' }),
    ],
    edges: [{ id: 'edge-1', fromId: 'mem-1', toId: 'exp-1', relation: 'related-to', actor: 'tester', createdAt: '2026-12-22T00:00:00.000Z' }],
    outbox: [
      { id: 1, eventType: 'memory.captured', subjectId: 'mem-1', revision: 1, payload: { typeId: 'memory.fact', text: 'OUTBOX_RAW_PAYLOAD' },
        createdAt: '2026-12-22T10:00:00.000Z', processedAt: null },
      { id: 2, eventType: 'experience.captured', subjectId: 'exp-1', revision: 1, payload: { secret: 'OUTBOX_RAW_PAYLOAD' },
        createdAt: '2026-12-22T10:00:01.000Z', processedAt: '2026-12-22T10:00:02.000Z' },
    ],
    runs: [
      { id: 'run-a', kind: 'manual', status: 'succeeded', cursorBefore: { n: 1 }, cursorAfter: { n: 2 },
        startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.000Z', stats: { ok: 1 }, error: null },
      { id: 'run-b', kind: 'sleep', status: 'running', cursorBefore: null, cursorAfter: null,
        startedAt: '2026-12-22T11:00:00.000Z', endedAt: null, stats: null, error: null },
    ],
    switches: [
      { id: 'memory.pack', title: 'Memory pack', owner: 'memory-pack', default: true, enabled: true, override: null, dependsOn: [],
        effect: { frontend: 'controls.memory.pack', backend: 'memory-pack.enabled' } },
      { id: 'ui.shell', title: 'UI shell', owner: 'ui-shell', default: true, enabled: true, override: null, dependsOn: [],
        effect: { frontend: 'controls.ui.shell', backend: 'ui.shell.enabled' } },
      { id: 'ui.inbox', title: 'Review inbox', owner: 'ui-shell', default: true, enabled: false, override: false, dependsOn: ['ui.shell'],
        effect: { frontend: 'controls.ui.inbox', backend: 'ui.inbox.enabled' } },
    ],
  };
}

test('exact DTO shapes, titles, shapes, theme ids and edges for starMap/knowledgeTree/inbox/skillManager with frozen fixtures', () => {
  const env = makeEnv(richFixture());
  const ov = env.api.overview();
  assert.deepEqual(keys(ov), OVERVIEW_KEYS);
  assert.equal(ov.generatedAt, ISO);
  assert.equal(ov.totalNodes, 5);
  assert.equal(ov.totalEdges, 1);
  assert.equal(ov.totalOutbox, 2);
  assert.deepEqual(ov.byType, { 'memory.fact': 2, 'experience.lesson': 1, 'skill.entry': 1, 'custom.type': 1 });
  assert.deepEqual(ov.byState, { candidate: 1, verified: 1, draft: 1, 'custom-state': 1, active: 1 });
  assert.deepEqual(ov.byTheme, { work: 2, __uncategorized__: 2, 'odd-theme': 1 });

  const map = env.api.starMap();
  assert.deepEqual(keys(map), STARMAP_KEYS);
  assert.equal(map.generatedAt, ISO);
  assert.deepEqual(map.root, { id: 'engram-root', title: 'Engram', shape: 'icosahedron' });
  assert.deepEqual(keys(map.root), ROOT_KEYS);
  assert.deepEqual(map.nodes.map((node) => node.id), ['mem-1', 'exp-1', 'skill-1', 'odd-1', 'mem-2']);
  for (const node of map.nodes) assert.deepEqual(keys(node), STAR_NODE_KEYS);
  const byId = new Map(map.nodes.map((node) => [node.id, node]));
  assert.equal(byId.get('mem-1').shape, 'octahedron');
  assert.equal(byId.get('exp-1').shape, 'cube');
  assert.equal(byId.get('skill-1').shape, 'icosahedron');
  assert.equal(byId.get('odd-1').shape, 'sphere');
  assert.equal(byId.get('mem-1').title, 'Memory One');
  assert.equal(byId.get('exp-1').title, 'Experience first line');
  assert.equal(byId.get('skill-1').title, 'Skill One');
  assert.equal(byId.get('odd-1').title, 'odd-1');
  assert.equal(byId.get('mem-2').title, 'L'.repeat(80) + '…');
  assert.equal(byId.get('mem-2').theme, 'work');
  assert.equal(byId.get('exp-1').theme, null);
  assert.equal(byId.get('mem-1').schemaVersion, 1);
  assert.equal(byId.get('mem-1').revision, 2);
  assert.equal(byId.get('odd-1').updatedAt, null);
  for (const node of map.nodes) assert.match(node.themeId, /^theme-[0-9a-f]{12}$/);
  assert.equal(byId.get('mem-1').themeId, byId.get('mem-2').themeId, 'same theme -> same themeId');
  assert.notEqual(byId.get('mem-1').themeId, byId.get('exp-1').themeId);
  assert.notEqual(byId.get('exp-1').themeId, byId.get('odd-1').themeId);
  assert.equal(map.edges.length, 1);
  assert.deepEqual(keys(map.edges[0]), STAR_EDGE_KEYS);
  assert.deepEqual(map.edges[0], { id: 'edge-1', fromId: 'mem-1', toId: 'exp-1', relation: 'related-to' });
  for (const theme of map.themes) {
    assert.deepEqual(keys(theme), STAR_THEME_KEYS);
    assert.equal(theme.shape, 'dodecahedron');
    assert.match(theme.id, /^theme-[0-9a-f]{12}$/);
  }
  assert.equal(map.themes.length, 3);
  assert.deepEqual(map.themes.map((theme) => theme.label).sort(), ['Uncategorized', 'odd-theme', 'work'].sort());
  assert.deepEqual(map.themes.map((theme) => theme.label), map.themes.map((theme) => theme.label).sort((a, b) => a.localeCompare(b)));
  const nullTheme = map.themes.find((theme) => theme.theme === null);
  assert.equal(nullTheme.label, 'Uncategorized');
  assert.equal(nullTheme.count, 2);
  assert.equal(nullTheme.id, byId.get('exp-1').themeId);
  assert.equal(map.themes.find((theme) => theme.theme === 'work').count, 2);

  const tree = env.api.knowledgeTree();
  assert.deepEqual(keys(tree), TREE_KEYS);
  assert.equal(tree.generatedAt, ISO);
  assert.equal(tree.themes.length, 3);
  assert.deepEqual(tree.themes.map((theme) => theme.label), tree.themes.map((theme) => theme.label).sort((a, b) => a.localeCompare(b)));
  for (const theme of tree.themes) {
    assert.deepEqual(keys(theme), TREE_THEME_KEYS);
    assert.match(theme.themeId, /^theme-[0-9a-f]{12}$/);
    let childTotal = 0;
    for (const child of theme.children) {
      assert.deepEqual(keys(child), TREE_CHILD_KEYS);
      assert.equal(child.count, child.nodes.length);
      childTotal += child.count;
      for (const node of child.nodes) assert.deepEqual(keys(node), TREE_NODE_KEYS);
    }
    assert.equal(theme.count, childTotal);
  }
  const treeNull = tree.themes.find((theme) => theme.theme === null);
  assert.equal(treeNull.themeId, nullTheme.id);
  assert.deepEqual(treeNull.children.map((child) => child.typeId), ['experience.lesson', 'skill.entry']);
  assert.deepEqual(treeNull.children.map((child) => child.label), ['experience', 'skill']);
  assert.deepEqual(treeNull.children.map((child) => child.shape), ['cube', 'icosahedron']);
  assert.deepEqual(treeNull.children[1].nodes, [{ id: 'skill-1', title: 'Skill One', state: 'draft', revision: 1 }]);
  const treeOdd = tree.themes.find((theme) => theme.theme === 'odd-theme');
  assert.deepEqual(treeOdd.children, [{ typeId: 'custom.type', label: 'custom.type', shape: 'sphere', count: 1,
    nodes: [{ id: 'odd-1', title: 'odd-1', state: 'custom-state', revision: 1 }] }]);
  const treeWork = tree.themes.find((theme) => theme.theme === 'work');
  assert.equal(treeWork.count, 2);
  assert.deepEqual(treeWork.children.map((child) => child.typeId), ['memory.fact']);
  assert.ok(treeWork.children[0].nodes.some((node) => node.id === 'mem-1' && node.title === 'Memory One'));

  const inbox = env.api.inbox();
  assert.deepEqual(keys(inbox), INBOX_KEYS);
  assert.deepEqual(keys(inbox.experience), ['items', 'sources', 'total']);
  assert.deepEqual(keys(inbox.rules), ['capabilities', 'counts', 'items', 'state', 'total']);
  assert.deepEqual(inbox.rules, { total: 0, counts: { draft: 0, active: 0, superseded: 0, retired: 0 }, state: null, items: [], capabilities: { canActivate: false, canRetire: false, canCapture: false } });
  assert.equal(inbox.generatedAt, ISO);
  assert.equal(inbox.total, 3);
  assert.deepEqual(inbox.items.map((item) => item.id), ['exp-1', 'skill-1', 'mem-1'], 'newest updatedAt first');
  for (const item of inbox.items) assert.deepEqual(keys(item), INBOX_ITEM_KEYS);
  const inboxById = new Map(inbox.items.map((item) => [item.id, item]));
  assert.deepEqual(inboxById.get('mem-1').actions, ['promote', 'reject', 'retire']);
  assert.deepEqual(inboxById.get('exp-1').actions, ['activate', 'retire']);
  assert.deepEqual(inboxById.get('skill-1').actions, [], 'skill drafts are reviewed in the skill studio, never actioned from the inbox');
  assert.equal(inboxById.get('mem-1').theme, 'work');
  assert.equal(inboxById.get('exp-1').theme, null);
  assert.equal(inboxById.get('exp-1').title, 'Experience first line');
  assert.equal(inboxById.get('exp-1').excerpt, 'Experience first line\r\nEXPERIENCE_SECRET_TAIL');
  assert.equal(inboxById.get('skill-1').excerpt, 'Skill description one', 'skill excerpt uses description, not body');
  const memExcerpt = inboxById.get('mem-1').excerpt;
  assert.ok(memExcerpt.startsWith('A'.repeat(240)));
  assert.ok(memExcerpt.endsWith('…'));
  assert.ok(memExcerpt.length <= 241);
  assert.equal(memExcerpt.includes('MEM_SECRET_TAIL'), false, 'excerpt must stop at the 240-char prefix');
  assert.equal(JSON.stringify(inbox).includes('SKILL_SECRET_BODY'), false);

  const skills = env.api.skillManager();
  assert.deepEqual(keys(skills), SKILL_KEYS);
  assert.equal(skills.generatedAt, ISO);
  assert.equal(skills.total, 1);
  assert.equal(skills.items.length, 1);
  const skill = skills.items[0];
  assert.deepEqual(keys(skill), SKILL_ITEM_KEYS);
  assert.deepEqual(skill, { id: 'skill-1', name: 'Skill One', description: 'Skill description one', state: 'draft', revision: 1,
    tags: ['ui', 'k7'], revHash: 'rev-hash-1', files: [{ path: 'SKILL.md', sha256: 'sha-1', size: 42, role: 'document' }],
    updatedAt: '2026-12-21T00:00:00.000Z', actions: ['activate', 'revise', 'retire'], ageDays: 2, staleAdvice: null });
  assert.deepEqual(keys(skill.files[0]), SKILL_FILE_KEYS);

  const serialized = JSON.stringify([map, tree, skills]);
  for (const marker of ['SKILL_SECRET_BODY', 'FILE_SECRET_CONTENT', 'MEM_SECRET_TAIL', 'EXPERIENCE_SECRET_TAIL', 'OUTBOX_RAW_PAYLOAD']) {
    assert.equal(serialized.includes(marker), false, 'starMap/knowledgeTree/skillManager must not carry text: ' + marker);
  }
  for (const node of map.nodes) {
    for (const forbidden of ['data', 'text', 'body', 'description', 'payload', 'files', 'tags', 'content']) {
      assert.equal(Object.hasOwn(node, forbidden), false, 'starMap node leaks ' + forbidden);
    }
  }
});

test('runtimeTrace and controls: exact keys, totals, newest-first ordering, limits, raw outbox payload and effect mapping', () => {
  const fixture = richFixture();
  const env = makeEnv(fixture);
  const trace = env.api.runtimeTrace();
  assert.deepEqual(keys(trace), TRACE_KEYS);
  assert.equal(trace.generatedAt, ISO);
  assert.deepEqual(trace.runs.map((run) => run.id), ['run-b', 'run-a'], 'newest startedAt first, all kinds');
  for (const run of trace.runs) assert.deepEqual(keys(run), RUN_KEYS);
  assert.deepEqual(trace.runs, [...fixture.runs].reverse());
  assert.deepEqual(trace.outbox.map((row) => row.id), [2, 1], 'latest outbox first');
  for (const row of trace.outbox) assert.deepEqual(keys(row), OUTBOX_ROW_KEYS);
  assert.equal(trace.outbox[0].processedAt, '2026-12-22T10:00:02.000Z');
  assert.equal(trace.outbox[1].processedAt, null);
  assert.deepEqual(trace.outbox[0].payload, { secret: 'OUTBOX_RAW_PAYLOAD' }, 'known design: raw outbox payload is included');
  assert.deepEqual(trace.outbox[1].payload, { typeId: 'memory.fact', text: 'OUTBOX_RAW_PAYLOAD' });

  const controls = env.api.controls();
  assert.deepEqual(keys(controls), CONTROLS_KEYS);
  assert.equal(controls.generatedAt, ISO);
  assert.equal(controls.enabled, 2);
  assert.equal(controls.disabled, 1);
  assert.equal(controls.enabled + controls.disabled, controls.switches.length);
  assert.equal(controls.switches.length, 3);
  for (const entry of controls.switches) {
    assert.deepEqual(keys(entry), CONTROL_SWITCH_KEYS);
    assert.equal(entry.effect.frontend.startsWith('controls.'), true); assert.equal(entry.effect.backend.endsWith('.enabled'), true);
  }
  assert.deepEqual(controls.switches, fixture.switches.map((entry) => ({
    id: entry.id, title: entry.title, owner: entry.owner, default: entry.default,
    enabled: entry.enabled, override: entry.override, dependsOn: [...entry.dependsOn], effect: { frontend: entry.effect.frontend, backend: entry.effect.backend },
  })));

  env.resetCalls();
  const limited = env.api.runtimeTrace({ limit: 2 });
  assert.deepEqual(limited.runs.map((run) => run.id), ['run-b', 'run-a']);
  assert.deepEqual(limited.outbox.map((row) => row.id), [2, 1]);
  assert.deepEqual(limited.totals, { runs: 2, outbox: 2, pendingOutbox: 1 });
  assert.deepEqual(env.args.listRuns, [{}]);
  assert.deepEqual(env.args.listOutbox, [{}]);
  assert.equal(env.calls.listNodes, 0);
});

test('controls DTO carries group only when the hub snapshot defines it, without changing legacy keys', () => {
  const fixture = richFixture();
  const grouped = { ...fixture.switches[0], group: '知识处理/记忆' };
  const env = makeEnv({ ...fixture, switches: [grouped, fixture.switches[1]] });
  const controls = env.api.controls();
  assert.equal(controls.switches.length, 2);
  assert.equal(controls.switches[0].group, '知识处理/记忆');
  assert.equal(controls.switches[0].title, grouped.title);
  assert.deepEqual(keys(controls.switches[0]), [...CONTROL_SWITCH_KEYS, 'group'].sort());
  assert.equal(Object.prototype.hasOwnProperty.call(controls.switches[1], 'group'), false);
  assert.deepEqual(keys(controls.switches[1]), CONTROL_SWITCH_KEYS);
});

test('every memory/experience/skill state: inbox only returns the four pending pairs; skillManager lists all skill states with fresh action copies', () => {
  const memoryStates = ['candidate', 'active', 'contested', 'superseded', 'expired', 'retired', 'rejected'];
  const experienceStates = ['candidate', 'verified', 'active', 'weakened', 'stale', 'superseded', 'retired'];
  const skillStates = ['draft', 'active', 'deprecated', 'retired'];
  const nodes = [];
  let tick = 0;
  const add = (typeId, state, data) => {
    tick += 1;
    nodes.push(makeNode({ id: typeId + ':' + state, typeId, state, updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, tick)).toISOString(), data }));
  };
  for (const state of memoryStates) add('memory.fact', state, { text: 'memory ' + state });
  for (const state of experienceStates) add('experience.lesson', state, { text: 'experience ' + state });
  for (const state of skillStates) add('skill.entry', state, { name: 'skill ' + state, description: 'desc ' + state, body: 'BODY_' + state });
  const env = makeEnv({ nodes });

  const overview = env.api.overview();
  assert.equal(overview.totalNodes, 18);
  for (const state of memoryStates) assert.equal(typeof overview.byState[state], 'number');
  for (const state of experienceStates) assert.equal(typeof overview.byState[state], 'number');
  for (const state of skillStates) assert.equal(typeof overview.byState[state], 'number');
  assert.equal(overview.byState.candidate, 2);
  assert.equal(overview.byState.retired, 3);
  assert.equal(Object.values(overview.byState).reduce((sum, n) => sum + n, 0), 18);

  const pending = env.api.inbox();
  assert.equal(pending.total, 4);
  assert.deepEqual(new Set(pending.items.map((item) => item.id)), new Set([
    'memory.fact:candidate', 'experience.lesson:candidate', 'experience.lesson:verified', 'skill.entry:draft',
  ]));
  const expectedInboxActions = {
    'memory.fact:candidate': ['promote', 'reject', 'retire'],
    'experience.lesson:candidate': ['verify', 'retire'],
    'experience.lesson:verified': ['activate', 'retire'],
    'skill.entry:draft': [],
  };
  for (const item of pending.items) assert.deepEqual(item.actions, expectedInboxActions[item.id]);
  for (const state of memoryStates.filter((s) => s !== 'candidate')) assert.equal(pending.items.some((i) => i.id === 'memory.fact:' + state), false);
  for (const state of experienceStates.filter((s) => s !== 'candidate' && s !== 'verified')) assert.equal(pending.items.some((i) => i.id === 'experience.lesson:' + state), false);
  for (const state of skillStates.filter((s) => s !== 'draft')) assert.equal(pending.items.some((i) => i.id === 'skill.entry:' + state), false);

  const expectedSkillActions = {
    draft: ['activate', 'revise', 'retire'], active: ['deprecate', 'retire', 'revise'],
    deprecated: ['retire', 'revise'], retired: ['restore'],
  };
  const skills = env.api.skillManager();
  assert.equal(skills.total, 4);
  assert.deepEqual(skills.items.map((item) => item.state).sort(), [...skillStates].sort());
  for (const item of skills.items) {
    assert.deepEqual(item.actions, expectedSkillActions[item.state]);
    assert.equal(Object.hasOwn(item, 'body'), false);
    assert.equal(JSON.stringify(item).includes('BODY_'), false);
  }

  // Fresh action arrays: mutating one read cannot poison the module constants or later reads.
  for (const item of env.api.inbox().items) item.actions.push('MUTATED');
  for (const item of env.api.skillManager().items) item.actions.push('MUTATED');
  const inboxAgain = env.api.inbox();
  const skillsAgain = env.api.skillManager();
  for (const item of inboxAgain.items) assert.deepEqual(item.actions, expectedInboxActions[item.id]);
  for (const item of skillsAgain.items) assert.deepEqual(item.actions, expectedSkillActions[item.state]);
  const inboxThird = env.api.inbox();
  const skillsThird = env.api.skillManager();
  for (let index = 0; index < inboxAgain.items.length; index += 1) {
    assert.notEqual(inboxAgain.items[index].actions, inboxThird.items[index].actions, 'inbox actions must be fresh arrays per call');
  }
  for (let index = 0; index < skillsAgain.items.length; index += 1) {
    assert.notEqual(skillsAgain.items[index].actions, skillsThird.items[index].actions, 'skill actions must be fresh arrays per call');
  }
});

test('limit boundaries and option validation for every view and getView', () => {
  const nodes = [];
  for (let index = 0; index < 4; index += 1) {
    nodes.push(makeNode({ id: 'mem-' + index, state: 'candidate', data: { title: 'M' + index },
      updatedAt: new Date(Date.UTC(2026, 11, 2, 0, 0, index)).toISOString() }));
    nodes.push(makeNode({ id: 'skill-' + index, typeId: 'skill.entry', state: 'draft', theme: 't',
      data: { name: 'S' + index, description: 'd' }, updatedAt: new Date(Date.UTC(2026, 11, 3, 0, 0, index)).toISOString() }));
  }
  const runs = Array.from({ length: 3 }, (_, index) => ({ id: 'run-' + index, kind: 'k', status: 'succeeded', cursorBefore: null,
    cursorAfter: null, startedAt: new Date(Date.UTC(2026, 11, 4, 0, 0, index)).toISOString(), endedAt: null, stats: null, error: null }));
  const outbox = Array.from({ length: 5 }, (_, index) => ({ id: index + 1, eventType: 'evt', subjectId: 's' + index, revision: 1,
    payload: { index }, createdAt: new Date(Date.UTC(2026, 11, 5, 0, 0, index)).toISOString(), processedAt: null }));
  const switches = [{ id: 'a.switch', title: 'A', owner: 'o', default: true, enabled: false, override: false, dependsOn: [] }];
  const env = makeEnv({ nodes, runs, outbox, switches });
  const api = env.api;

  assert.equal(api.inbox().total, 8);
  assert.equal(api.inbox({ limit: 1 }).items.length, 1);
  assert.equal(api.inbox({ limit: 1 }).total, 8, 'total counts all pending items before the limit');
  assert.deepEqual(api.inbox({ limit: 2 }).items.map((item) => item.id), ['skill-3', 'skill-2']);
  assert.equal(api.inbox({ limit: 500 }).items.length, 8);
  assert.equal(api.inbox({ limit: undefined }).items.length, 8);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 501, '1', null, true, {}, [1], Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => api.inbox({ limit: bad }), vErr('VIEW_INVALID'), 'inbox limit ' + String(bad));
  }

  assert.equal(api.skillManager().total, 4);
  assert.equal(api.skillManager({ limit: 1 }).items.length, 1);
  assert.equal(api.skillManager({ limit: 1 }).total, 4);
  assert.deepEqual(api.skillManager({ limit: 2 }).items.map((item) => item.id), ['skill-3', 'skill-2']);
  assert.equal(api.skillManager({ limit: 500 }).items.length, 4);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 501, '1', null, false, {}, [1]]) {
    assert.throws(() => api.skillManager({ limit: bad }), vErr('VIEW_INVALID'), 'skillManager limit ' + String(bad));
  }

  assert.equal(api.runtimeTrace().runs.length, 3);
  assert.deepEqual(api.runtimeTrace({ limit: 1 }).runs.map((run) => run.id), ['run-2']);
  assert.deepEqual(api.runtimeTrace({ limit: 1 }).outbox.map((row) => row.id), [5]);
  assert.deepEqual(api.runtimeTrace({ limit: 2 }).outbox.map((row) => row.id), [5, 4]);
  assert.deepEqual(api.runtimeTrace({ limit: 2 }).runs.map((run) => run.id), ['run-2', 'run-1']);
  assert.equal(api.runtimeTrace({ limit: 200 }).runs.length, 3);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 201, '1', null, true, {}, [1]]) {
    assert.throws(() => api.runtimeTrace({ limit: bad }), vErr('VIEW_INVALID'), 'runtimeTrace limit ' + String(bad));
  }

  for (const name of ['overview', 'starMap', 'knowledgeTree', 'controls', 'home']) {
    assert.throws(() => api[name]({ limit: 1 }), vErr('VIEW_INVALID'), name + ' accepts no options');
  }
  for (const name of ['inbox', 'skillManager', 'runtimeTrace']) {
    assert.throws(() => api[name]({ bogus: true }), vErr('VIEW_INVALID'), name + ' unknown option');
    assert.throws(() => api[name]({ state: 'candidate' }), vErr('VIEW_INVALID'), name + ' state is not an option');
  }
  for (const name of VIEWS) {
    for (const bad of [null, [], 'x', 5, true, new Date(), () => {}]) {
      assert.throws(() => api[name](bad), vErr('VIEW_INVALID'), name + ' non-plain options ' + Object.prototype.toString.call(bad));
    }
    assert.doesNotThrow(() => api[name](Object.freeze({})));
  }

  for (const name of VIEWS) {
    assert.deepEqual(api.getView(name), api[name](), 'getView(' + name + ') returns the same DTO');
  }
  assert.deepEqual(api.getView('inbox', { limit: 1 }).items, api.inbox({ limit: 1 }).items);
  assert.deepEqual(api.getView('inbox', { limit: 1 }).items.map((item) => item.id), ['skill-3']);
  assert.equal(api.getView('runtimeTrace', { limit: 1 }).runs.length, 1);
  assert.throws(() => api.getView('inbox', { limit: 0 }), vErr('VIEW_INVALID'));
  assert.throws(() => api.getView('inbox', { bogus: true }), vErr('VIEW_INVALID'));
  assert.throws(() => api.getView('overview', { limit: 1 }), vErr('VIEW_INVALID'));
  assert.throws(() => api.getView('overview', null), vErr('VIEW_INVALID'));
  assert.throws(() => api.getView('inbox', []), vErr('VIEW_INVALID'));
  for (const unknown of ['', ' ', 'overview ', 'Overview', 'getView', 'getview', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'nope',
    null, undefined, 0, 42, true, {}, [], new String('inbox'), () => 'inbox']) {
    assert.throws(() => api.getView(unknown), vErr('VIEW_UNKNOWN'), 'getView unknown ' + String(unknown));
  }

  // caller options are not mutated or remembered
  const options = { limit: 2 };
  api.inbox(options);
  assert.deepEqual(options, { limit: 2 });
});

test('every view snapshots option getters once, calls only the documented provider methods with {} and stamps generatedAt once via now', () => {
  const fixture = richFixture();
  const env = makeEnv(fixture);
  const api = env.api;
  const expected = {
    overview: { listNodes: 1, listEdges: 1, listOutbox: 1, listRuns: 0, snapshot: 0 },
    starMap: { listNodes: 1, listEdges: 1, listOutbox: 0, listRuns: 0, snapshot: 0 },
    knowledgeTree: { listNodes: 1, listEdges: 1, listOutbox: 0, listRuns: 0, snapshot: 0 },
    inbox: { listNodes: 1, listEdges: 1, listOutbox: 0, listRuns: 0, snapshot: 1 },
    skillManager: { listNodes: 1, listEdges: 0, listOutbox: 0, listRuns: 0, snapshot: 0 },
    runtimeTrace: { listNodes: 0, listEdges: 0, listOutbox: 1, listRuns: 1, snapshot: 0 },
    controls: { listNodes: 0, listEdges: 0, listOutbox: 0, listRuns: 0, snapshot: 1 },
    home: { listNodes: 1, listEdges: 0, listOutbox: 0, listRuns: 1, snapshot: 1 },
  };
  for (const name of VIEWS) {
    env.resetCalls();
    const out = api[name]();
    const actual = { listNodes: env.calls.listNodes, listEdges: env.calls.listEdges, listOutbox: env.calls.listOutbox,
      listRuns: env.calls.listRuns, snapshot: env.calls.snapshot };
    assert.deepEqual(actual, expected[name], name + ' provider call counts');
    assert.equal(env.calls.now, 1, name + ' calls now exactly once');
    assert.equal(out.generatedAt, ISO);
    if (name === 'home') {
      assert.deepEqual(env.args.listRuns, [{ status: 'failed' }], 'home asks governance for failed runs only');
      for (const key of ['listNodes', 'listEdges', 'listOutbox']) for (const argument of env.args[key]) assert.deepEqual(argument, {});
    } else for (const list of Object.values(env.args)) for (const argument of list) assert.deepEqual(argument, {});
  }
  env.resetCalls();
  assert.equal(api.getView('starMap').generatedAt, ISO);
  assert.equal(env.calls.now, 1);
  assert.deepEqual({ listNodes: env.calls.listNodes, listEdges: env.calls.listEdges, listOutbox: env.calls.listOutbox, listRuns: env.calls.listRuns, snapshot: env.calls.snapshot },
    expected.starMap);

  let reads = 0;
  const options = { get limit() { reads += 1; return 1; } };
  const direct = api.inbox(options);
  assert.equal(reads, 1, 'direct inbox reads a limit getter once');
  assert.equal(direct.items.length, 1);
  reads = 0;
  const via = api.getView('inbox', options);
  assert.equal(reads, 1, 'getView -> inbox reads a limit getter once');
  assert.equal(via.items.length, 1);
  reads = 0;
  api.runtimeTrace(options);
  assert.equal(reads, 1);
  reads = 0;
  api.skillManager(options);
  assert.equal(reads, 1);

  let unknownReads = 0;
  const bad = { get bogus() { unknownReads += 1; return 1; } };
  assert.throws(() => api.inbox(bad), vErr('VIEW_INVALID'));
  assert.equal(unknownReads, 1, 'unknown option getter is still only read once while snapshotting');

  // constructor validation: VIEW_INVALID for missing/broken collaborators or now
  const graph = { listNodes: () => [], listEdges: () => [], listOutbox: () => [] };
  const governance = { listRuns: () => [] };
  const switches = { snapshot: () => [] };
  assert.throws(() => new ViewApi({}), vErr('VIEW_INVALID'));
  assert.throws(() => new ViewApi({ graph, governance }), vErr('VIEW_INVALID'));
  assert.throws(() => new ViewApi({ graph: null, governance, switches }), vErr('VIEW_INVALID'));
  assert.throws(() => new ViewApi({ graph: { ...graph, listOutbox: undefined }, governance, switches }), vErr('VIEW_INVALID'));
  assert.throws(() => new ViewApi({ graph, governance: { listRuns: 1 }, switches }), vErr('VIEW_INVALID'));
  assert.throws(() => new ViewApi({ graph, governance, switches: { isEnabled: () => true } }), vErr('VIEW_INVALID'));
  assert.throws(() => new ViewApi({ graph, governance, switches, now: 5 }), vErr('VIEW_INVALID'));
  const defaultNow = new ViewApi({ graph, governance, switches });
  const stamped = defaultNow.overview().generatedAt;
  assert.equal(typeof stamped, 'string');
  assert.equal(Number.isNaN(Date.parse(stamped)), false, 'default now produces an ISO timestamp');
});

test('zero-node boundary: every view returns its empty shape, root still present, controls counts both zero and getView agrees', () => {
  const env = makeEnv();
  const api = env.api;
  assert.deepEqual(api.overview(), { generatedAt: ISO, totalNodes: 0, byType: {}, byState: {}, byTheme: {}, totalEdges: 0, totalOutbox: 0 });
  assert.deepEqual(api.starMap(), { generatedAt: ISO, root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' }, themes: [], nodes: [], edges: [] });
  assert.deepEqual(api.knowledgeTree(), { generatedAt: ISO, totalThemes: 0, totalNodes: 0, totalEdges: 0, themes: [], edges: [] });
  assert.deepEqual(api.inbox(), { generatedAt: ISO, total: 0, items: [], experience: { total: 0, items: [], sources: [] }, rules: { total: 0, counts: { draft: 0, active: 0, superseded: 0, retired: 0 }, state: null, items: [], capabilities: { canActivate: false, canRetire: false, canCapture: false } } });
  assert.deepEqual(api.skillManager(), { generatedAt: ISO, total: 0, items: [] });
  assert.deepEqual(api.runtimeTrace(), { generatedAt: ISO, runs: [], outbox: [], totals: { runs: 0, outbox: 0, pendingOutbox: 0 } });
  assert.deepEqual(api.controls(), { generatedAt: ISO, switches: [], enabled: 0, disabled: 0 });
  assert.deepEqual(api.getView('starMap'), api.starMap());
  assert.deepEqual(api.getView('knowledgeTree'), api.knowledgeTree());
  for (const item of api.inbox({ limit: 500 }).items) assert.fail('empty inbox returned ' + item.id);
  for (const item of api.skillManager({ limit: 500 }).items) assert.fail('empty skillManager returned ' + item.id);

  // no nodes, but edges/runs/outbox still flow through untouched
  const env2 = makeEnv({ edges: richFixture().edges, outbox: richFixture().outbox, runs: richFixture().runs });
  const ov = env2.api.overview();
  assert.equal(ov.totalNodes, 0);
  assert.equal(ov.totalEdges, 1);
  assert.equal(ov.totalOutbox, 2);
  assert.deepEqual(ov.byType, {});
  const map = env2.api.starMap();
  assert.deepEqual(map.nodes, []);
  assert.deepEqual(map.themes, []);
  assert.deepEqual(map.edges.map((edge) => edge.id), ['edge-1']);
  assert.equal(env2.api.runtimeTrace().runs.length, 2);
  assert.equal(env2.api.runtimeTrace().outbox.length, 2);
});

test('[REGRESSION] overview counts prototype-named types/states/themes as own enumerable keys without polluting or collapsing them', () => {
  const nodes = [
    makeNode({ id: 'p1', typeId: '__proto__', state: '__proto__', theme: '__proto__', data: { text: 'p1' } }),
    makeNode({ id: 'p2', typeId: '__proto__', state: '__proto__', theme: '__proto__', data: { text: 'p2' } }),
    makeNode({ id: 'p3', typeId: 'constructor', state: 'constructor', theme: 'toString', data: { text: 'p3' } }),
    makeNode({ id: 'p4', typeId: 'toString', state: 'toString', theme: 'constructor', data: { text: 'p4' } }),
    makeNode({ id: 'p5', typeId: 'hasOwnProperty', state: 'valueOf', theme: 'hasOwnProperty', data: { text: 'p5' } }),
  ];
  const env = makeEnv({ nodes });
  const ov = env.api.overview();
  assert.equal(ov.totalNodes, 5);
  assert.equal(Object.getPrototypeOf(ov.byType), Object.prototype);
  assert.equal(Object.getPrototypeOf(ov.byState), Object.prototype);
  assert.equal(Object.getPrototypeOf(ov.byTheme), Object.prototype);
  for (const bucket of ['byType', 'byState', 'byTheme']) {
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      if (!Object.prototype.hasOwnProperty.call(ov[bucket], key)) continue;
      assert.equal(typeof ov[bucket][key], 'number', bucket + '.' + key + ' must be a count, not a function/object');
    }
  }
  assert.equal(ov.byType['__proto__'], 2);
  assert.equal(ov.byType.constructor, 1);
  assert.equal(ov.byType.toString, 1);
  assert.equal(ov.byType.hasOwnProperty, 1);
  assert.equal(ov.byState['__proto__'], 2);
  assert.equal(ov.byState.constructor, 1);
  assert.equal(ov.byState.toString, 1);
  assert.equal(ov.byState.valueOf, 1);
  assert.equal(ov.byTheme['__proto__'], 2);
  assert.equal(ov.byTheme.toString, 1);
  assert.equal(ov.byTheme.constructor, 1);
  assert.equal(ov.byTheme.hasOwnProperty, 1);
  assert.equal(Object.keys(ov.byType).sort().join(','), '__proto__,constructor,hasOwnProperty,toString');
  assert.equal(JSON.parse(JSON.stringify(ov.byType)).__proto__, 2, 'JSON keeps the own __proto__ count');
  assert.equal(JSON.stringify(ov.byType).includes('"__proto__":2'), true);
  assert.equal(({}).polluted, undefined);

  const map = env.api.starMap();
  assert.equal(map.nodes.length, 5);
  for (const node of map.nodes) {
    assert.equal(typeof node.themeId, 'string');
    assert.match(node.themeId, /^theme-[0-9a-f]{12}$/);
  }
  const themeValues = map.themes.map((theme) => theme.theme).sort();
  assert.deepEqual(themeValues, ['__proto__', 'constructor', 'hasOwnProperty', 'toString'].sort());
  assert.equal(new Set(map.themes.map((theme) => theme.id)).size, 4, 'prototype-named themes keep distinct ids');
  assert.equal(map.themes.find((theme) => theme.theme === '__proto__').count, 2);
  const tree = env.api.knowledgeTree();
  assert.equal(tree.themes.length, 4);
  assert.equal(new Set(tree.themes.map((theme) => theme.themeId)).size, 4);
  const protoTree = tree.themes.find((theme) => theme.theme === '__proto__');
  assert.equal(protoTree.children.length, 1);
  assert.equal(protoTree.children[0].typeId, '__proto__');
  assert.equal(protoTree.children[0].count, 2);
});

test('[REGRESSION] unknown typeId/state named after Object.prototype keys fall back cleanly (was [DEFECT]: non-string shape/label, inbox/skillManager TypeError)', () => {
  // Minimal reproduction: GAM accepts any non-empty typeId/state (and "constructor" even matches
  // the schema type-id pattern). README promises unknown types are 'sphere' and that inbox only
  // returns pending review states. SHAPE/TYPE_LABEL/PENDING_STATES/SKILL_ACTIONS are plain object
  // literals, so inherited members are returned instead of falling back.
  const env = makeEnv({ nodes: [
    makeNode({ id: 'ctor', typeId: 'constructor', state: 'candidate', data: { text: 'constructor node' } }),
    makeNode({ id: 'proto', typeId: '__proto__', state: 'candidate', data: { text: 'proto node' } }),
    makeNode({ id: 'weird-skill', typeId: 'skill.entry', state: 'constructor', data: { name: 'Weird Skill', description: 'd' } }),
  ] });
  const map = env.api.starMap();
  // 'constructor' and '__proto__' are unknown types -> sphere; the third node is a real skill.entry
  // (its state 'constructor' is unknown to SKILL_ACTIONS only, so its shape is still icosahedron).
  assert.deepEqual(map.nodes.map((node) => node.shape), ['sphere', 'sphere', 'icosahedron'], 'unknown types must fall back to sphere');
  const tree = env.api.knowledgeTree();
  for (const theme of tree.themes) {
    for (const child of theme.children) {
      if (child.typeId === 'skill.entry') continue;
      assert.equal(child.label, child.typeId, 'unknown type label must fall back to the typeId string');
      assert.equal(child.shape, 'sphere');
    }
  }
  assert.doesNotThrow(() => env.api.inbox(), 'inbox must ignore unknown type nodes instead of throwing');
  assert.deepEqual(env.api.inbox().items, []);
  const skills = env.api.skillManager();
  assert.equal(skills.items[0].state, 'constructor');
  assert.deepEqual(skills.items[0].actions, [], 'an unknown skill state has no action hints');
});

test('[REGRESSION] a real theme string "__uncategorized__" must not collapse into the null-theme bucket (was [DEFECT])', () => {
  // Minimal reproduction: one node with no theme and one node whose real theme is the
  // internal sentinel "__uncategorized__". README says themes are grouped by theme and the
  // null theme is labeled Uncategorized with its own id; these are two distinct themes.
  const env = makeEnv({ nodes: [
    makeNode({ id: 'null-theme', theme: null, data: { title: 'Null Theme' } }),
    makeNode({ id: 'sentinel-theme', theme: '__uncategorized__', data: { title: 'Sentinel Theme' } }),
  ] });
  const ov = env.api.overview();
  assert.equal(ov.byTheme['__uncategorized__'], 1, 'overview.byTheme merged the null theme with a real theme named __uncategorized__');
  assert.equal(Object.keys(ov.byTheme).length, 2, 'the two distinct themes must live in two buckets');
  assert.equal(Object.values(ov.byTheme).reduce((sum, count) => sum + count, 0), 2);
  const map = env.api.starMap();
  const nullNode = map.nodes.find((node) => node.id === 'null-theme');
  const sentinelNode = map.nodes.find((node) => node.id === 'sentinel-theme');
  assert.notEqual(sentinelNode.themeId, nullNode.themeId, 'starMap gives a distinct theme its own themeId');
  assert.equal(map.themes.length, 2, 'starMap must expose two theme groups');
  assert.deepEqual(map.themes.map((theme) => theme.count).sort(), [1, 1]);
  assert.equal(map.themes.some((theme) => theme.theme === '__uncategorized__'), true);
  assert.equal(map.themes.find((theme) => theme.theme === null).count, 1);
  const tree = env.api.knowledgeTree();
  assert.equal(tree.themes.length, 2, 'knowledgeTree must expose two theme groups');
  assert.deepEqual(tree.themes.map((theme) => theme.count).sort(), [1, 1]);
});

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7-adv-view-'));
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
  return { kernel, root, memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'),
    skill: kernel.ctx.get('skillPack'), writeGate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'),
    graph: kernel.ctx.get('gamGraph'), switches: kernel.ctx.get('featureSwitches'), views: kernel.ctx.get(VIEW_API_SERVICE) };
}
const move = (b, node, toState) => b.writeGate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState, actor: 'k7a-adversary' });

test('live kernel: all eight methods are read-only and mutating every returned DTO cannot change GAM, governance, outbox, switches or later reads', async (t) => {
  const b = await boot(t);
  assert.equal(typeof b.views.overview, 'function');
  assert.equal(VIEW_API_SERVICE, 'viewApi');
  const active = b.memory.capture({ text: 'Memory active body', title: 'Active Memory', theme: 'storage' });
  move(b, active, 'active');
  const mc = b.memory.capture({ text: 'Memory candidate body', title: 'Candidate Memory' });
  const ec = b.experience.capture({ text: 'Experience candidate body', title: 'Candidate Experience', theme: 'storage', conditions: ['windows'], tags: ['review'] });
  const ev = b.experience.capture({ text: 'Experience verified body', title: 'Verified Experience', conditions: ['node'] });
  move(b, ev, 'verified');
  const sd = b.skill.draft({ name: 'Draft Skill', description: 'Skill review draft', body: 'SECRET_SKILL_BODY', tags: ['ui'] });
  const sa = b.skill.draft({ name: 'Active Skill', description: 'Active skill', body: 'ACTIVE_SECRET_BODY' });
  b.skill.activate({ nodeId: sa.id, expectedRevision: sa.revision, reviewer: 'k7a-adversary' });
  b.graph.addEdge({ fromId: active.id, relation: 'related-to', toId: ec.id, actor: 'k7a-adversary' });
  b.governance.startRun({ id: 'run-1', kind: 'test', cursorBefore: { n: 1 } });
  b.governance.finishRun({ id: 'run-1', status: 'succeeded', cursorAfter: { n: 2 }, stats: { ok: 1 } });
  b.governance.startRun({ id: 'run-2', kind: 'sleep', cursorBefore: null });
  b.governance.finishRun({ id: 'run-2', status: 'failed', cursorAfter: null, stats: {}, error: 'boom' });

  const state = () => JSON.stringify({
    nodes: b.graph.listNodes({}), edges: b.graph.listEdges({}), outbox: b.graph.listOutbox({}),
    runs: b.governance.listRuns({}), switches: b.switches.snapshot(),
  });
  const before = state();
  const shape = () => JSON.stringify(Object.fromEntries(VIEWS.map((name) => {
    const dto = b.views[name]();
    return [name, { ...dto, generatedAt: '*' }];
  })));
  const baseline = shape();
  const collect = () => ({
    overview: b.views.overview(), starMap: b.views.starMap(), knowledgeTree: b.views.knowledgeTree(),
    inbox: b.views.inbox(), skillManager: b.views.skillManager(), runtimeTrace: b.views.runtimeTrace(), controls: b.views.controls(), home: b.views.home(),
    getViewInbox: b.views.getView('inbox'), getViewStarMap: b.views.getView('starMap'),
  });
  const first = collect();
  assert.equal(state(), before, 'read-only calls must not change graph/governance/outbox/switches');
  assert.equal(JSON.stringify(first.inbox.items.some((item) => item.state === 'draft')), 'true');
  assert.equal(first.inbox.total, 4);
  assert.equal(first.skillManager.total, 2);
  assert.equal(first.starMap.nodes.length, 6);
  for (const name of VIEWS) assert.equal(Number.isNaN(Date.parse(first[name].generatedAt)), false, name + '.generatedAt ISO');

  // Mutate every returned DTO aggressively.
  const ov = first.overview;
  ov.totalNodes = 999; ov.totalEdges = 999; ov.totalOutbox = 999; ov.generatedAt = 'x';
  ov.byType['memory.fact'] = 999; ov.byState.candidate = 999; ov.byTheme.storage = 999;
  const map = first.starMap;
  map.root.title = 'hacked'; map.root.shape = 'hacked';
  map.themes.forEach((theme) => { theme.count = 999; theme.label = 'hacked'; });
  map.themes.push({ id: 'hacked' });
  map.nodes.forEach((node) => { node.title = 'hacked'; node.themeId = 'hacked'; node.shape = 'hacked'; node.state = 'hacked'; });
  map.nodes.push({ id: 'hacked' });
  map.edges.forEach((edge) => { edge.fromId = 'hacked'; edge.relation = 'hacked'; });
  map.edges.push({ id: 'hacked' });
  const tree = first.knowledgeTree;
  tree.themes.forEach((theme) => {
    theme.count = 999; theme.label = 'hacked';
    theme.children.forEach((child) => { child.count = 999; child.label = 'hacked'; child.nodes.forEach((node) => { node.title = 'hacked'; node.state = 'hacked'; }); child.nodes.push({ id: 'hacked' }); });
    theme.children.push({ typeId: 'hacked' });
  });
  tree.themes.push({ themeId: 'hacked' });
  const inbox = first.inbox;
  inbox.total = 999; inbox.items.forEach((item) => { item.title = 'hacked'; item.excerpt = 'hacked'; item.state = 'hacked'; item.actions.push('hacked'); item.actions[0] = 'hacked'; });
  inbox.items.push({ id: 'hacked' }); inbox.items.pop(); inbox.items.length = 0;
  const skills = first.skillManager;
  skills.total = 999; skills.items.forEach((item) => { item.name = 'hacked'; item.description = 'hacked'; item.tags.push('hacked'); item.files.push({ path: 'hacked' }); item.actions.push('hacked'); item.actions[0] = 'hacked'; });
  skills.items.push({ id: 'hacked' }); skills.items.length = 0;
  const trace = first.runtimeTrace;
  trace.runs.forEach((run) => { run.status = 'hacked'; run.stats = 'hacked'; run.cursorBefore = 'hacked'; });
  trace.runs.push({ id: 'hacked' }); trace.runs.length = 0;
  trace.outbox.forEach((row) => { row.eventType = 'hacked'; row.payload = 'hacked'; row.processedAt = 'hacked'; });
  trace.outbox.push({ id: 999 }); trace.outbox.length = 0;
  const controls = first.controls;
  controls.enabled = 999; controls.disabled = 999;
  controls.switches.forEach((entry) => { entry.enabled = !entry.enabled; entry.override = true; entry.default = false; entry.dependsOn.push('hacked'); });
  controls.switches.push({ id: 'hacked' }); controls.switches.length = 0;
  first.getViewInbox.total = 999; first.getViewInbox.items.length = 0;
  first.getViewStarMap.nodes.length = 0;

  assert.equal(state(), before, 'mutating DTOs must not write GAM/governance/outbox/switches');
  const second = collect();
  assert.equal(shape(), baseline, 'later reads must equal the pre-mutation baseline');
  assert.equal(second.inbox.total, 4);
  assert.equal(second.skillManager.total, 2);
  assert.equal(second.starMap.nodes.length, 6);
  assert.equal(second.inbox.items.some((item) => item.actions.includes('hacked')), false);
  assert.equal(second.skillManager.items.some((item) => item.actions.includes('hacked') || item.tags.includes('hacked')), false);
  assert.equal(JSON.stringify(second).includes('hacked'), false);
  assert.equal(JSON.stringify(second.skillManager).includes('SECRET_SKILL_BODY'), false);
  assert.equal(JSON.stringify(second.skillManager).includes('ACTIVE_SECRET_BODY'), false);
});
