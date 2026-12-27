// M7.2b2 S-6: read-only derived ageDays / staleAdvice in skillManager.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ViewApi, ViewApiError } from '../src/index.js';

const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const DAY = 86400000;
const vErr = (code) => (error) => error instanceof ViewApiError && error.code === code;
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
function skill(id, state, updatedAt, extra = {}) {
  return { id, typeId: 'skill.entry', schemaVersion: 1, state, revision: 1, updatedAt, data: { name: 'Skill ' + id, description: 'desc ' + id, whenToUse: 'when', tags: ['t'], disableModelInvocation: false, userInvocable: true, revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 10, role: 'document' }] }, ...extra };
}
function makeEnv(nodes, now = NOW) {
  const calls = { listNodes: 0, listRevisions: 0, listReviews: 0, listRuns: 0, snapshot: 0, now: 0 };
  const graph = {
    listNodes() { calls.listNodes += 1; return nodes; },
    listEdges() { return []; },
    listOutbox() { return []; },
    listRevisions() { calls.listRevisions += 1; return [{ revision: 1, state: 'draft', data: { revHash: 'a'.repeat(64) }, actor: 'skill-pack', reason: null, createdAt: iso(DAY) }]; },
  };
  const governance = { listRuns() { calls.listRuns += 1; return []; }, listReviews() { calls.listReviews += 1; return []; } };
  const switches = { snapshot() { calls.snapshot += 1; return []; } };
  const api = new ViewApi({ graph, governance, switches, now: () => { calls.now += 1; return now; } });
  return { api, calls };
}
const stale = (threshold, age) => ({ action: 'retire', reason: 'draft-stale', thresholdDays: threshold, ageDays: age });

test('b2-age-1 default staleDays 30: a 29-day-old draft shows ageDays 29 and staleAdvice null', () => {
  const node = skill('d29', 'draft', iso(29 * DAY));
  const { api } = makeEnv([node]);
  const view = api.skillManager();
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].ageDays, 29); assert.equal(view.items[0].staleAdvice, null);
  const detail = api.skillManager({ nodeId: 'd29' });
  assert.equal(detail.detail.ageDays, 29); assert.equal(detail.detail.staleAdvice, null);
});

test('b2-age-2 threshold boundary: 30 days old produces staleAdvice {action:retire, reason:draft-stale, thresholdDays:30, ageDays:30}; 31 days reports ageDays 31', () => {
  const { api } = makeEnv([skill('d30', 'draft', iso(30 * DAY)), skill('d31', 'draft', iso(31 * DAY))]);
  const items = Object.fromEntries(api.skillManager().items.map((item) => [item.id, item]));
  assert.equal(items.d30.ageDays, 30); assert.deepEqual(items.d30.staleAdvice, stale(30, 30));
  assert.equal(items.d31.ageDays, 31); assert.deepEqual(items.d31.staleAdvice, stale(30, 31));
  const detail = api.skillManager({ nodeId: 'd30' });
  assert.deepEqual(detail.detail.staleAdvice, stale(30, 30));
});

test('b2-age-3 ageDays floors whole days and honors millisecond/timezone stamps', () => {
  const minusOneMs = new Date(NOW - 1).toISOString();
  const almostTwoDays = iso(2 * DAY + 23 * 3600000 + 59 * 60000 + 59999);
  const offsetStamp = '2026-12-25T20:00:00.000+08:00'; // = 2026-12-25T12:00:00Z, exactly 2 days before NOW
  const { api } = makeEnv([
    skill('now-1ms', 'draft', minusOneMs),
    skill('almost2', 'draft', almostTwoDays),
    skill('offset2', 'draft', offsetStamp),
    skill('ms', 'draft', '2026-12-26T12:00:00.123Z'),
  ]);
  const items = Object.fromEntries(api.skillManager().items.map((item) => [item.id, item]));
  assert.equal(items['now-1ms'].ageDays, 0); assert.equal(items['now-1ms'].staleAdvice, null);
  assert.equal(items.almost2.ageDays, 2); assert.equal(items.almost2.staleAdvice, null);
  assert.equal(items.offset2.ageDays, 2); assert.equal(items.offset2.staleAdvice, null);
  assert.equal(items.ms.ageDays, 0); assert.equal(items.ms.staleAdvice, null);
});

test('b2-age-4 active, deprecated and retired skills never carry ageDays or staleAdvice, even when very old', () => {
  const nodes = [skill('a', 'active', iso(1000 * DAY)), skill('p', 'deprecated', iso(1000 * DAY)), skill('r', 'retired', iso(1000 * DAY)), skill('d', 'draft', iso(1000 * DAY))];
  const { api } = makeEnv(nodes);
  const items = Object.fromEntries(api.skillManager().items.map((item) => [item.id, item]));
  for (const id of ['a', 'p', 'r']) { assert.equal(items[id].ageDays, null); assert.equal(items[id].staleAdvice, null); assert.equal(Object.hasOwn(items[id], 'ageDays'), true); assert.equal(Object.hasOwn(items[id], 'staleAdvice'), true); }
  assert.equal(items.d.ageDays, 1000); assert.deepEqual(items.d.staleAdvice, stale(30, 1000));
  for (const id of ['a', 'p', 'r']) {
    const detail = api.skillManager({ nodeId: id }).detail;
    assert.equal(detail.ageDays, null); assert.equal(detail.staleAdvice, null);
    assert.equal(detail.state, id === 'a' ? 'active' : id === 'p' ? 'deprecated' : 'retired', 'age never changes state');
  }
  assert.equal(api.skillManager().items.find((item) => item.id === 'a').state, 'active');
});

test('b2-age-5 missing, malformed or future updatedAt never yields a false stale suggestion', () => {
  const nodes = [
    skill('missing', 'draft', undefined), skill('null', 'draft', null), skill('empty', 'draft', ''), skill('bad', 'draft', 'not-a-date'),
    skill('number', 'draft', 7), skill('future', 'draft', new Date(NOW + 5 * DAY).toISOString()), skill('exact', 'draft', new Date(NOW).toISOString()),
  ];
  const { api } = makeEnv(nodes);
  const items = Object.fromEntries(api.skillManager().items.map((item) => [item.id, item]));
  for (const id of ['missing', 'null', 'empty', 'bad', 'number']) { assert.equal(items[id].ageDays, null, id); assert.equal(items[id].staleAdvice, null, id); }
  assert.equal(items.future.ageDays, 0); assert.equal(items.future.staleAdvice, null);
  assert.equal(items.exact.ageDays, 0); assert.equal(items.exact.staleAdvice, null);
  assert.equal(api.skillManager({ staleDays: 1 }).items.find((item) => item.id === 'exact').staleAdvice, null);
});

test('b2-age-6 staleDays option: default 30, legal 1..3650 safe integers, everything else VIEW_INVALID; threshold changes only the suggestion', () => {
  const node = skill('d', 'draft', iso(10 * DAY));
  const { api } = makeEnv([node]);
  assert.equal(api.skillManager().items[0].staleAdvice, null);
  assert.equal(api.skillManager({ staleDays: 11 }).items[0].staleAdvice, null);
  assert.deepEqual(api.skillManager({ staleDays: 10 }).items[0].staleAdvice, stale(10, 10));
  assert.deepEqual(api.skillManager({ staleDays: 1 }).items[0].staleAdvice, stale(1, 10));
  assert.equal(api.skillManager({ staleDays: 3650 }).items[0].staleAdvice, null);
  for (const bad of [0, -1, 1.5, '30', null, {}, [], true, NaN, Infinity, 3651, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => api.skillManager({ staleDays: bad }), vErr('VIEW_INVALID'), String(bad));
  }
  assert.throws(() => api.skillManager({ staleDays: 30, bogus: true }), vErr('VIEW_INVALID'));
  assert.throws(() => api.skillManager({ nodeId: '', staleDays: 30 }), vErr('VIEW_INVALID'));
  assert.equal(api.skillManager({ staleDays: 1 }).items[0].ageDays, 10, 'the option changes only the advice threshold');
});

test('b2-age-7 aging is read-only: nodes/updatedAt JSON, revisions, reviews and audit rows are untouched; ViewApi exposes no state-changing method', () => {
  const nodes = [skill('d', 'draft', iso(45 * DAY)), skill('a', 'active', iso(45 * DAY))];
  const { api, calls } = makeEnv(nodes);
  const before = JSON.stringify(nodes);
  const { api: listApi } = makeEnv(nodes);
  listApi.skillManager();
  assert.equal(JSON.stringify(nodes), before);
  const detailBefore = JSON.stringify(nodes);
  const view = listApi.skillManager({ nodeId: 'd', staleDays: 1 });
  assert.equal(JSON.stringify(nodes), detailBefore, 'detail read does not mutate node data or updatedAt');
  assert.equal(view.detail.updatedAt, iso(45 * DAY));
  assert.deepEqual(view.detail.staleAdvice, stale(1, 45));
  assert.equal(calls.listRevisions, 0); assert.equal(calls.listReviews, 0);
  const protoNames = Object.getOwnPropertyNames(Object.getPrototypeOf(api));
  for (const forbidden of ['retire', 'deprecate', 'delete', 'write', 'setState', 'transition', 'reviseTags', 'activate']) assert.equal(protoNames.includes(forbidden), false, 'no mutator ' + forbidden);
  const { api: ctl } = makeEnv(nodes);
  const snap = JSON.stringify(nodes);
  ctl.skillManager({ staleDays: 1 }); ctl.skillManager({ nodeId: 'd', staleDays: 3650 });
  assert.equal(JSON.stringify(nodes), snap, 'repeat reads leave the snapshots untouched');
  assert.equal(calls.listRuns, 0); assert.equal(calls.snapshot, 0);
});

test('b2-age-8 items and detail agree on age fields; only skillManager gains them and other views are unchanged', () => {
  const nodes = [skill('d', 'draft', iso(40 * DAY)), skill('a', 'active', iso(40 * DAY))];
  const { api, calls } = makeEnv(nodes);
  const list = api.skillManager();
  const itemD = list.items.find((item) => item.id === 'd'); const itemA = list.items.find((item) => item.id === 'a');
  const detailD = api.skillManager({ nodeId: 'd' }).detail; const detailA = api.skillManager({ nodeId: 'a' }).detail;
  assert.equal(detailD.ageDays, itemD.ageDays); assert.deepEqual(detailD.staleAdvice, itemD.staleAdvice);
  assert.equal(detailA.ageDays, itemA.ageDays); assert.deepEqual(detailA.staleAdvice, itemA.staleAdvice);
  assert.equal(detailD.staleAdvice.action, 'retire'); assert.equal(detailD.staleAdvice.reason, 'draft-stale'); assert.equal(detailD.staleAdvice.thresholdDays, 30); assert.equal(detailD.staleAdvice.ageDays, 40);
  assert.equal(calls.now, 3, 'one clock read per skillManager call');
  assert.equal(calls.listRevisions, 2); assert.equal(calls.listReviews, 2, 'detail reads history/reviews once each');
  for (const name of ['overview', 'starMap', 'knowledgeTree', 'inbox', 'runtimeTrace', 'controls']) {
    const dto = api[name]();
    const text = JSON.stringify(dto);
    assert.equal(text.includes('ageDays'), false, name + ' must not gain ageDays');
    assert.equal(text.includes('staleAdvice'), false, name + ' must not gain staleAdvice');
    assert.throws(() => api[name]({ staleDays: 30 }), vErr('VIEW_INVALID'), name + ' does not accept staleDays');
  }
  assert.equal(api.getView('skillManager', { staleDays: 30 }).items.find((item) => item.id === 'd').ageDays, 40);
  const beforeOthers = calls.now;
  for (const name of ['overview', 'starMap', 'knowledgeTree', 'inbox', 'runtimeTrace', 'controls']) { api[name](); }
  assert.equal(calls.now, beforeOthers + 6, 'each other view keeps its own single stamp read');
});
