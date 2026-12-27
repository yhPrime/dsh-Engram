// m8-P2 VC-HOME-3: read-only home overview projection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VIEW_API_METHODS } from 'engram-contracts';
import { ViewApi, ViewApiError, viewApiPlugin, VIEW_API_SERVICE } from '../src/index.js';
import { buildHomeView, CRITICAL_HOME_SWITCH_IDS, HOME_TODO_LIMIT, HOME_RUN_LIMIT } from '../src/home-view.js';

const DAY = 86400000;
const NOW = Date.UTC(2027, 0, 15, 0, 0, 0);
const t = (days) => new Date(NOW - days * DAY).toISOString();

function nodesFixture() {
  return [
    { id: 'r-rule-new', typeId: 'rule.directive', schemaVersion: 2, state: 'draft', revision: 1, updatedAt: t(5), data: { title: 'Rule new', text: 'SECRET-RULE-TEXT' } },
    { id: 'r-rule-old', typeId: 'rule.directive', schemaVersion: 2, state: 'draft', revision: 1, updatedAt: t(9), data: { title: 'Rule old', text: 'SECRET-RULE-OLD-TEXT' } },
    { id: 's-stale', typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 1, updatedAt: t(40), data: { name: 'Stale skill', body: 'SECRET-SKILL-BODY', files: [{ path: 'SKILL.md', content: 'SECRET-SKILL-FILE' }] } },
    { id: 's-fresh', typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 1, updatedAt: t(5), data: { name: 'Fresh skill' } },
    { id: 's-active', typeId: 'skill.entry', schemaVersion: 1, state: 'active', revision: 2, updatedAt: t(1), data: { name: 'Active skill' } },
    { id: 's-bad-version', typeId: 'skill.entry', schemaVersion: 2, state: 'draft', revision: 1, updatedAt: t(1), data: { name: 'Excluded skill' } },
    { id: 'e-noev', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: t(3), data: { title: 'No evidence', body: 'SECRET-EXP-BODY', excerpt: 'SECRET-EXP-EXCERPT' } },
    { id: 'e-noout', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 1, updatedAt: t(4), data: { title: 'No outcome' } },
    { id: 'e-complete', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 1, updatedAt: t(1), data: { title: 'Complete lesson' } },
    { id: 'e-bad-version', typeId: 'experience.lesson', schemaVersion: 2, state: 'candidate', revision: 1, updatedAt: t(1), data: { title: 'Excluded lesson' } },
    { id: 'm-cand1', typeId: 'memory.fact', schemaVersion: 3, state: 'candidate', revision: 1, updatedAt: t(2), data: { title: 'Memory candidate one', body: 'SECRET-MEMORY-BODY', files: [{ name: 'SECRET-FILE-NAME' }], excerpt: 'SECRET-MEMORY-EXCERPT' } },
    { id: 'm-cand0', typeId: 'memory.fact', schemaVersion: 3, state: 'candidate', revision: 1, updatedAt: t(2), data: { title: 'Memory candidate zero' } },
    { id: 'm-active', typeId: 'memory.fact', schemaVersion: 3, state: 'active', revision: 4, updatedAt: t(0), data: { title: 'Memory active' } },
    { id: 'x-note', typeId: 'other.type', schemaVersion: 1, state: 'active', revision: 1, updatedAt: t(0), data: { title: 'Ignored' } },
  ];
}
const evidenceFixture = () => [{ id: 'ev1', nodeId: 'e-noout' }, { id: 'ev2', nodeId: 'e-complete' }];
const feedbackFixture = () => [{ id: 'fb1', nodeId: 'e-complete' }];

function switchesFixture() {
  const list = [];
  for (const id of CRITICAL_HOME_SWITCH_IDS) {
    const entry = { id, title: 'Title ' + id, owner: 'test', group: 'Group/' + id, default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'f', backend: 'b' } };
    if (id === 'rule.review') Object.assign(entry, { enabled: false });
    if (id === 'skill.activate') Object.assign(entry, { enabled: false, override: false });
    if (id === 'experience.verify') Object.assign(entry, { enabled: false, override: true });
    if (id === 'background.jobs') Object.assign(entry, { enabled: false });
    if (id === 'memory.pack') Object.assign(entry, { enabled: true, override: true });
    list.push(entry);
  }
  list.push({ id: 'ui.shell', title: 'Shell', owner: 'ui-shell', group: 'Group/shell', default: true, enabled: true, override: null, dependsOn: [], effect: null });
  list.push({ id: 'ui.star-map', title: 'Star map', owner: 'ui-shell', group: 'Group/ui', default: true, enabled: false, override: false, dependsOn: ['ui.shell'], effect: null });
  list.push({ id: 'ui.star-map.labels', title: 'Labels', owner: 'ui-shell', group: 'Group/ui', default: false, enabled: false, override: null, dependsOn: ['ui.star-map'], effect: null });
  return list;
}
function jobRows() {
  return [
    { jobId: 'j-dead', enabled: true, status: 'dead_letter', nextRunAt: null, attempts: 3, maxAttempts: 3, cursor: null, lastRunAt: t(2), lastError: 'dead boom', lastStats: null, intervalMs: 60000, leaseMs: 30000, backoffBaseMs: 1000, backoffMaxMs: 60000, lease: null, createdAt: t(10), updatedAt: t(2) },
    { jobId: 'j-retry', enabled: true, status: 'retry_wait', nextRunAt: t(0), attempts: 1, maxAttempts: 3, cursor: null, lastRunAt: t(1), lastError: 'retry boom', lastStats: null, intervalMs: 60000, leaseMs: 30000, backoffBaseMs: 1000, backoffMaxMs: 60000, lease: null, createdAt: t(10), updatedAt: t(1) },
    { jobId: 'j-healthy', enabled: true, status: 'pending', nextRunAt: t(0), attempts: 0, maxAttempts: 3, cursor: null, lastRunAt: null, lastError: null, lastStats: null, intervalMs: 60000, leaseMs: 30000, backoffBaseMs: 1000, backoffMaxMs: 60000, lease: null, createdAt: t(10), updatedAt: t(0) },
    { jobId: 'j-retry-clean', enabled: true, status: 'retry_wait', nextRunAt: t(0), attempts: 1, maxAttempts: 3, cursor: null, lastRunAt: t(1), lastError: null, lastStats: null, intervalMs: 60000, leaseMs: 30000, backoffBaseMs: 1000, backoffMaxMs: 60000, lease: null, createdAt: t(10), updatedAt: t(0) },
  ];
}
function failedRunsFixture() {
  const rows = [];
  for (let index = 0; index < 7; index += 1) {
    const letter = String.fromCharCode(97 + index);
    rows.push({ id: 'run-' + letter, kind: 'batch', status: 'failed', startedAt: t(index), endedAt: t(index), error: 'boom-' + letter });
  }
  rows.push({ id: 'run-ok', kind: 'batch', status: 'completed', startedAt: t(0), endedAt: t(0), error: null });
  rows.push({ id: 'run-live', kind: 'batch', status: 'running', startedAt: t(0), endedAt: null, error: null });
  // Tie on startedAt: run-e and run-f are re-timed to the same instant; id ascending must win.
  rows[5].startedAt = t(4);
  return rows;
}
function apiFixture(extra = {}) {
  const nodes = nodesFixture(); const switches = switchesFixture(); const evidence = evidenceFixture(); const feedback = feedbackFixture();
  const graph = { listNodes: () => nodes, listEdges: () => [], listOutbox: () => [], listRevisions: () => [] };
  const governance = { listRuns: () => [], listEvidence: () => evidence, listFeedback: () => feedback };
  return new ViewApi({ graph, governance, switches: { snapshot: () => switches }, now: () => NOW, ...extra });
}

test('VC-HOME-3 contracts: home is the ninth ViewApi method and options are strictly empty', () => {
  assert.equal(VIEW_API_METHODS.length, 9);
  assert.ok(VIEW_API_METHODS.includes('home'));
  assert.equal(HOME_TODO_LIMIT, 8); assert.equal(HOME_RUN_LIMIT, 5);
  assert.equal(CRITICAL_HOME_SWITCH_IDS.length, 15); assert.equal(Object.isFrozen(CRITICAL_HOME_SWITCH_IDS), true);
  assert.deepEqual([...CRITICAL_HOME_SWITCH_IDS].sort(), ['auto.production', 'background.jobs', 'capture.assistant', 'experience.capture', 'experience.pack', 'experience.verify', 'memory.capture', 'memory.pack', 'memory.review', 'rule.capture', 'rule.pack', 'rule.review', 'skill.activate', 'skill.draft', 'skill.pack']);
  const api = apiFixture();
  assert.deepEqual(api.getView('home'), api.home());
  for (const bad of [{ x: 1 }, null, 'home', [], { limit: 1 }]) {
    assert.throws(() => api.home(bad), (error) => error instanceof ViewApiError && error.code === 'VIEW_INVALID');
  }
  assert.throws(() => api.getView('home', { x: 1 }), (error) => error instanceof ViewApiError && error.code === 'VIEW_INVALID');
});

test('VC-HOME-3 domains reconcile with inbox/skillManager/overview and todo counts equal domain pending', () => {
  const api = apiFixture();
  const home = api.home();
  const overview = api.overview(); const inbox = api.inbox(); const skills = api.skillManager(); const controls = api.controls();
  assert.equal(home.generatedAt, new Date(NOW).toISOString());
  assert.deepEqual(home.domains, {
    memory: { total: 3, active: 1, pending: 2, byState: { active: 1, candidate: 2 } },
    experience: { total: 3, active: 0, pending: 3, byState: { candidate: 1, verified: 2 } },
    skill: { total: 3, active: 1, pending: 2, byState: { draft: 2, active: 1 } },
    rule: { total: 2, active: 0, pending: 2, byState: { draft: 2 } },
  });
  assert.equal(home.domains.memory.total, overview.byType['memory.fact']);
  assert.equal(home.domains.experience.total, inbox.experience.total);
  assert.equal(home.domains.skill.total, skills.total);
  assert.equal(home.domains.rule.total, inbox.rules.total);
  assert.equal(home.domains.rule.pending, inbox.rules.counts.draft);
  for (const domain of ['memory', 'experience', 'skill', 'rule']) assert.equal(home.todos.counts[domain], home.domains[domain].pending, domain + ' counts equal pending');
  assert.equal(home.todos.counts.jobs, null);
  assert.equal(home.todos.total, 9);
  assert.equal(home.todos.items.length, 8);
  assert.ok(home.todos.total > home.todos.items.length, 'total keeps counting beyond the eight shown rows');
  assert.deepEqual(home.todos.items.map((item) => item.id), ['r-rule-old', 'r-rule-new', 's-stale', 's-fresh', 'e-noev', 'e-noout', 'm-cand0', 'm-cand1']);
  assert.deepEqual(home.todos.items.map((item) => item.kind), ['rule', 'rule', 'skill', 'skill', 'experience', 'experience', 'memory', 'memory']);
  assert.deepEqual(home.todos.items.map((item) => item.reason), ['pending-review', 'pending-review', 'stale-draft', 'draft', 'missing-evidence', 'missing-outcome', 'pending-review', 'pending-review']);
  assert.deepEqual(home.todos.items[0], { kind: 'rule', typeId: 'rule.directive', id: 'r-rule-old', title: 'Rule old', state: 'draft', reason: 'pending-review', updatedAt: t(9) });
  assert.equal(home.todos.items[2].title, 'Stale skill');
  assert.equal(home.todos.items[4].state, 'candidate');
  assert.equal(home.todos.items[5].state, 'verified');
  // switches reconcile with controls()
  assert.equal(home.switches.total, controls.switches.length);
  assert.equal(home.switches.total, 18);
  assert.equal(home.switches.enabled, controls.enabled);
  assert.equal(home.switches.enabled, 12);
  assert.equal(home.switches.disabled, controls.disabled);
  assert.equal(home.switches.disabled, 6);
  assert.equal(home.switches.overridden, controls.switches.filter((entry) => entry.override !== null && entry.override !== undefined).length);
  assert.equal(home.switches.overridden, 4);
  assert.ok(home.switches.criticalOff.every((entry) => CRITICAL_HOME_SWITCH_IDS.includes(entry.id)));
  assert.deepEqual(home.switches.criticalOff, [
    { id: 'background.jobs', title: 'Title background.jobs', group: 'Group/background.jobs', state: 'blocked' },
    { id: 'experience.verify', title: 'Title experience.verify', group: 'Group/experience.verify', state: 'blocked' },
    { id: 'rule.review', title: 'Title rule.review', group: 'Group/rule.review', state: 'blocked' },
    { id: 'skill.activate', title: 'Title skill.activate', group: 'Group/skill.activate', state: 'offManual' },
  ]);
  assert.equal(home.switches.criticalOff.some((entry) => entry.id === 'memory.pack'), false, 'enabled critical switch is not listed');
  assert.equal(home.switches.criticalOff.some((entry) => entry.id === 'ui.star-map.labels'), false, 'default-off optional switch is not in the critical list');
});

test('VC-HOME-3 ranking, stale boundary, tie-breaks and failed jobs', () => {
  const nodes = nodesFixture();
  const evidence = evidenceFixture(); const feedback = feedbackFixture();
  const switches = switchesFixture();
  const jobs = { status: () => ({ status: 'ready', jobs: jobRows() }) };
  const home = buildHomeView({ nodes, evidence, feedback, switches, failedRuns: failedRunsFixture(), backgroundJobs: jobs, now: NOW });
  assert.equal(home.todos.counts.jobs, 2);
  assert.equal(home.todos.total, 11);
  assert.equal(home.todos.items.length, 8);
  // Job rank comes after memory; with eight higher-ranked entries the jobs are cut from items only.
  assert.deepEqual(home.todos.items.map((item) => item.id), ['r-rule-old', 'r-rule-new', 's-stale', 's-fresh', 'e-noev', 'e-noout', 'm-cand0', 'm-cand1']);
  const small = buildHomeView({ nodes: [], evidence: [], feedback: [], switches: [], failedRuns: [], backgroundJobs: jobs, now: NOW });
  assert.deepEqual(small.todos.items, [
    { kind: 'job', id: 'j-dead', title: 'j-dead', state: 'dead_letter', reason: 'dead-letter', updatedAt: t(2), message: 'dead boom' },
    { kind: 'job', id: 'j-retry', title: 'j-retry', state: 'retry_wait', reason: 'retrying-job', updatedAt: t(1), message: 'retry boom' },
  ]);
  assert.equal(small.todos.total, 2); assert.equal(small.todos.counts.jobs, 2);
  // Stale boundary: exactly 30 days is stale, one day short is not.
  const staleNode = { id: 's-edge', typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 1, updatedAt: new Date(NOW - 30 * DAY).toISOString(), data: { name: 'Edge' } };
  const freshNode = { id: 's-under', typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 1, updatedAt: new Date(NOW - 29 * DAY - 23 * 3600000).toISOString(), data: { name: 'Under' } };
  const edge = buildHomeView({ nodes: [staleNode, freshNode], now: NOW });
  assert.equal(edge.todos.items.find((item) => item.id === 's-edge').reason, 'stale-draft');
  assert.equal(edge.todos.items.find((item) => item.id === 's-under').reason, 'draft');
  // Missing outcome sorted after missing evidence even when newer, and jobs sort after memory even when newer than memory.
  const rankCheck = buildHomeView({
    nodes: [
      { id: 'e-missing-out', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 1, updatedAt: t(0), data: { title: 'out' } },
      { id: 'e-missing-ev', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: t(20), data: { title: 'ev' } },
      { id: 'm-new', typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: t(0), data: { title: 'mem' } },
    ],
    evidence: [{ nodeId: 'e-missing-out' }], feedback: [],
    failedRuns: [],
    backgroundJobs: { status: () => ({ status: 'ready', jobs: [{ jobId: 'j-new', status: 'dead_letter', lastError: 'x', attempts: 1, maxAttempts: 1, updatedAt: t(0) }] }) },
    now: NOW,
  });
  assert.deepEqual(rankCheck.todos.items.map((item) => item.id), ['e-missing-ev', 'e-missing-out', 'm-new', 'j-new']);
  // Same-rank experience ties: updatedAt ascending wins, id ascending breaks equal stamps.
  const tie = buildHomeView({
    nodes: [
      { id: 'e-b', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: t(2), data: { title: 'b' } },
      { id: 'e-a', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: t(2), data: { title: 'a' } },
      { id: 'e-old', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: t(6), data: { title: 'old' } },
    ],
    now: NOW,
  });
  assert.deepEqual(tie.todos.items.map((item) => item.id), ['e-old', 'e-a', 'e-b']);
});

test('VC-HOME-3 backgroundJobs ready/paused/unavailable and throwing status degrade silently', () => {
  const ready = { status: () => ({ status: 'ready', jobs: jobRows() }) };
  const readyHome = buildHomeView({ nodes: [], failedRuns: [], backgroundJobs: ready, now: NOW });
  assert.equal(readyHome.anomalies.jobs.status, 'ready');
  assert.deepEqual(readyHome.anomalies.jobs.failed, [
    { id: 'j-retry', status: 'retry_wait', attempts: 1, maxAttempts: 3, lastError: 'retry boom', nextRunAt: t(0), lastRunAt: t(1), updatedAt: t(1) },
    { id: 'j-dead', status: 'dead_letter', attempts: 3, maxAttempts: 3, lastError: 'dead boom', nextRunAt: null, lastRunAt: t(2), updatedAt: t(2) },
  ]);
  assert.equal(readyHome.todos.counts.jobs, 2);
  const paused = buildHomeView({ nodes: [], failedRuns: [], backgroundJobs: { status: () => ({ status: 'paused', jobs: [] }) }, now: NOW }).anomalies.jobs;
  assert.deepEqual(paused, { status: 'paused', failed: [] });
  const unavailableCases = [
    undefined,
    null,
    {},
    { status: 'ready' },
    { status: () => { throw new Error('status failed'); } },
    { status: () => null },
    { status: () => ({ status: 'weird', jobs: jobRows() }) },
  ];
  for (const backgroundJobs of unavailableCases) {
    const home = buildHomeView({ nodes: [], failedRuns: [], backgroundJobs, now: NOW });
    assert.deepEqual(home.anomalies.jobs, { status: 'unavailable', failed: [] });
    assert.equal(home.todos.counts.jobs, null);
    assert.equal(home.todos.items.some((item) => item.kind === 'job'), false);
  }
  const api = apiFixture();
  const home = api.home();
  assert.deepEqual(home.anomalies.jobs, { status: 'unavailable', failed: [] });
  assert.equal(home.todos.counts.jobs, null);
  const direct = apiFixture({ backgroundJobs: ready }).home();
  assert.equal(direct.anomalies.jobs.failed.length, 2);
  assert.equal(direct.todos.counts.jobs, 2);
  assert.ok(direct.anomalies.items.every((item) => item.status === 'failed'));
});

test('VC-HOME-3 failed runs keep only failed rows, newest first, at most five, while total counts all', () => {
  const runs = failedRunsFixture();
  const home = buildHomeView({ nodes: [], failedRuns: runs, backgroundJobs: { status: () => ({ status: 'ready', jobs: jobRows() }) }, now: NOW });
  assert.equal(home.anomalies.items.length, HOME_RUN_LIMIT);
  assert.deepEqual(home.anomalies.items.map((item) => item.id), ['run-a', 'run-b', 'run-c', 'run-d', 'run-e']);
  assert.deepEqual(home.anomalies.items[0], { id: 'run-a', kind: 'batch', status: 'failed', startedAt: t(0), endedAt: t(0), error: 'boom-a' });
  assert.equal(home.anomalies.total, 2 + 7);
  assert.ok(home.anomalies.items.every((item) => item.status === 'failed'));
  assert.equal(home.anomalies.items.some((item) => item.id === 'run-ok' || item.id === 'run-live'), false);
  // Tie on startedAt resolves by id ascending; the sixth row is cut by the limit.
  const tie = buildHomeView({ nodes: [], failedRuns: [
    { id: 'run-z', kind: 'k', status: 'failed', startedAt: t(1), endedAt: t(0), error: 'z' },
    { id: 'run-a', kind: 'k', status: 'failed', startedAt: t(1), endedAt: t(0), error: 'a' },
  ], now: NOW });
  assert.deepEqual(tie.anomalies.items.map((item) => item.id), ['run-a', 'run-z']);
});

test('VC-HOME-3 read-only invariant, exact provider calls, no secrets/body/files/excerpt and plugin optional wiring', () => {
  const nodes = nodesFixture(); const switchList = switchesFixture(); const evidence = evidenceFixture(); const feedback = feedbackFixture(); const failedRuns = failedRunsFixture();
  const calls = { listNodes: 0, listEdges: 0, listOutbox: 0, snapshot: 0, listRuns: 0, listEvidence: 0, listFeedback: 0, now: 0 };
  const forbidden = (name) => () => { throw new Error('write method called: ' + name); };
  const graph = {
    listNodes(options) { calls.listNodes += 1; assert.deepEqual(options, {}); return nodes; },
    listEdges(options) { calls.listEdges += 1; return []; },
    listOutbox(options) { calls.listOutbox += 1; return []; },
    createNode: forbidden('createNode'), addNode: forbidden('addNode'), updateNode: forbidden('updateNode'), removeNode: forbidden('removeNode'),
  };
  const governance = {
    listRuns(options) { calls.listRuns += 1; assert.deepEqual(options, { status: 'failed' }); return failedRuns; },
    listEvidence(options) { calls.listEvidence += 1; assert.deepEqual(options, {}); return evidence; },
    listFeedback(options) { calls.listFeedback += 1; assert.deepEqual(options, {}); return feedback; },
    appendRun: forbidden('appendRun'), recordRun: forbidden('recordRun'), write: forbidden('write'),
  };
  const switches = {
    snapshot() { calls.snapshot += 1; return switchList; },
    setEnabled: forbidden('setEnabled'), clearOverride: forbidden('clearOverride'), register: forbidden('register'),
  };
  const jobService = {
    status() { return { status: 'ready', jobs: jobRows() }; },
    enqueue: forbidden('enqueue'), drain: forbidden('drain'),
  };
  const before = JSON.stringify({ nodes, switchList, evidence, feedback, failedRuns });
  const api = new ViewApi({ graph, governance, switches, now: () => { calls.now += 1; return NOW; }, backgroundJobs: jobService });
  const home = api.home();
  assert.deepEqual(calls, { listNodes: 1, listEdges: 0, listOutbox: 0, snapshot: 1, listRuns: 1, listEvidence: 1, listFeedback: 1, now: 1 });
  assert.equal(JSON.stringify({ nodes, switchList, evidence, feedback, failedRuns }), before, 'all source collections are untouched');
  const serialized = JSON.stringify(home);
  for (const secret of ['SECRET-RULE-TEXT', 'SECRET-SKILL-BODY', 'SECRET-SKILL-FILE', 'SECRET-EXP-BODY', 'SECRET-EXP-EXCERPT', 'SECRET-MEMORY-BODY', 'SECRET-FILE-NAME', 'SECRET-MEMORY-EXCERPT']) {
    assert.equal(serialized.includes(secret), false, 'no secret leaks: ' + secret);
  }
  const scan = (value) => {
    if (Array.isArray(value)) { for (const item of value) scan(item); return; }
    if (!value || typeof value !== 'object') return;
    for (const key of Object.keys(value)) {
      assert.equal(['body', 'files', 'excerpt'].includes(key), false, 'forbidden DTO key ' + key);
      scan(value[key]);
    }
  };
  scan(home);
  // Plugin: backgroundJobs is an optional ctx.get dependency resolved lazily and never imported.
  const pluginGraph = { listNodes: () => nodes, listEdges: () => [], listOutbox: () => [] };
  const pluginGovernance = { listRuns: () => [], listEvidence: () => evidence, listFeedback: () => feedback };
  const pluginSwitches = { snapshot: () => switchList };
  const pluginHome = (get) => {
    let provided = null;
    viewApiPlugin.apply({ gamGraph: pluginGraph, governance: pluginGovernance, featureSwitches: pluginSwitches, provide(name, value) { provided = { name, value }; }, ...(get ? { get } : {}) });
    assert.ok(provided); assert.equal(provided.name, VIEW_API_SERVICE); assert.ok(provided.value instanceof ViewApi);
    return provided.value.home();
  };
  const fetched = [];
  const withJobs = pluginHome((name) => { fetched.push(name); return name === 'backgroundJobs' ? jobService : undefined; });
  assert.equal(withJobs.anomalies.jobs.status, 'ready');
  assert.equal(withJobs.anomalies.jobs.failed.length, 2);
  assert.deepEqual(fetched, ['backgroundJobs']);
  const missing = pluginHome(undefined);
  assert.deepEqual(missing.anomalies.jobs, { status: 'unavailable', failed: [] });
  const throwing = pluginHome(() => { throw new Error('backgroundJobs unavailable'); });
  assert.deepEqual(throwing.anomalies.jobs, { status: 'unavailable', failed: [] });
  assert.equal(throwing.todos.counts.jobs, null);
});

test('VC-HOME-3 title fallback never derives from data.text and leaks no body text', () => {
  const secretText = 'SECRET-HOME-TEXT-FIRST-LINE\nSECRET-HOME-TEXT-SECOND-LINE';
  const titleless = [
    { id: 'm-titleless', typeId: 'memory.fact', schemaVersion: 3, state: 'candidate', revision: 1, updatedAt: t(1), data: { text: secretText } },
    { id: 'e-titleless', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 1, updatedAt: t(2), data: { text: secretText } },
    { id: 'r-titleless', typeId: 'rule.directive', schemaVersion: 2, state: 'draft', revision: 1, updatedAt: t(3), data: { text: secretText } },
    { id: 's-titleless', typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 1, updatedAt: t(4), data: { name: 'Named skill', text: secretText } },
  ];
  const api = new ViewApi({
    graph: { listNodes: () => titleless, listEdges: () => [], listOutbox: () => [] },
    governance: { listRuns: () => [], listEvidence: () => [], listFeedback: () => [] },
    switches: { snapshot: () => switchesFixture() }, now: () => NOW,
  });
  const home = api.home();
  assert.equal(home.todos.total, 4);
  assert.equal(home.todos.items.length, 4);
  const serialized = JSON.stringify(home);
  assert.equal(serialized.includes('SECRET-HOME-TEXT'), false, 'home() must not contain text-derived body content');
  assert.equal(serialized.includes('SECRET-HOME-TEXT-FIRST-LINE'), false, 'home() must not contain the first body line');
  const titles = new Map(home.todos.items.map((item) => [item.id, item.title]));
  assert.equal(titles.get('m-titleless'), 'm-titleless');
  assert.equal(titles.get('e-titleless'), 'e-titleless');
  assert.equal(titles.get('r-titleless'), 'r-titleless');
  assert.equal(titles.get('s-titleless'), 'Named skill');
});
