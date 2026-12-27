// M7.1 B: read-only inbox().rules directory and confirmation projection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ruleConfirmationDigest } from 'engram-contracts';
import { ViewApi, ViewApiError } from '../src/index.js';

const ISO = '2026-12-27T00:00:00.000Z';
const BASE_DATA = Object.freeze({ title: '规则标题', text: '第一条规则正文。\n第二行。', scope: 'project', environment: 'production', conditional: true, validFrom: '2026-12-26T00:00:00Z', validUntil: '2027-12-26T00:00:00Z' });
const FIXED_DIGEST = '0ad05d2dc37998c33a8d41dcb076afccce56b52e096f20595eb33a5889dda06b';
function rule(id, state, { revision = 1, data = {}, updatedAt = ISO } = {}) {
  const merged = { ...BASE_DATA, ...data };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return { id, typeId: 'rule.directive', schemaVersion: 1, state, revision, updatedAt, createdAt: ISO, data: merged };
}
function digestOf(node) { return ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data }); }
function signedReview(node, { decision = 'approve', reviewer = 'alice', reviewerId = 'r', createdAt = ISO, digest = digestOf(node), draftRevision = node.revision - 1, noteOverride = undefined } = {}) {
  const identity = createHash('sha256').update(JSON.stringify([node.id, draftRevision, digest]), 'utf8').digest('hex');
  const note = noteOverride !== undefined ? noteOverride : JSON.stringify({ kind: 'rule.activation-confirmation', version: 1, action: 'rule.activate', draftRevision, confirmationDigest: digest, policyVersion: 'rule-gate-v2', requestFingerprint: 'b'.repeat(64), confirmedVia: 'ui:inbox', userNote: null });
  return { id: 'rule-confirm:' + identity, nodeId: node.id, decision, reviewer, note, createdAt };
}
function makeEnv(nodes, { reviews = [], switches = [{ id: 'rule.review', enabled: true }, { id: 'rule.lifecycle', enabled: true }] } = {}) {
  const graph = { listNodes: () => nodes, listEdges: () => [], listOutbox: () => [] };
  const governance = { listRuns: () => [], listEvidence: () => [], listFeedback: () => [], listSources: () => [], listReviews: () => reviews };
  const api = new ViewApi({ graph, governance, switches: { snapshot: () => switches }, now: () => Date.parse(ISO) });
  return { api, nodes, reviews };
}
const vErr = (code) => (error) => error instanceof ViewApiError && error.code === code;

test('inbox.rules lists only real rule.directive nodes across all four states with exact counts; pending stays pending', () => {
  const nodes = [
    { id: 'mem-1', typeId: 'memory.fact', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: ISO, data: { title: 'Memory', text: 'MEMORY_ONLY_BODY' } },
    { id: 'exp-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: ISO, data: { title: 'Experience', text: 'EXPERIENCE_ONLY_BODY' } },
    { id: 'skill-1', typeId: 'skill.entry', schemaVersion: 1, state: 'draft', revision: 1, updatedAt: ISO, data: { name: 'Skill', description: 'SKILL_ONLY_BODY' } },
    rule('rule-draft', 'draft'), rule('rule-active', 'active', { revision: 2 }), rule('rule-superseded', 'superseded', { revision: 3 }), rule('rule-retired', 'retired', { revision: 2 }),
  ];
  const { api } = makeEnv(nodes);
  const inbox = api.inbox();
  assert.equal(inbox.total, 4);
  assert.equal(inbox.rules.total, 4);
  assert.deepEqual(inbox.rules.counts, { draft: 1, active: 1, superseded: 1, retired: 1 });
  assert.equal(inbox.rules.state, null);
  assert.deepEqual(inbox.rules.items.map((item) => item.id), ['rule-draft', 'rule-active', 'rule-superseded', 'rule-retired']);
  assert.ok(inbox.rules.items.every((item) => item.typeId === 'rule.directive'));
  const raw = JSON.stringify(inbox.rules);
  assert.equal(raw.includes('MEMORY_ONLY_BODY'), false);
  assert.equal(raw.includes('EXPERIENCE_ONLY_BODY'), false);
  assert.equal(raw.includes('SKILL_ONLY_BODY'), false);
  assert.equal(inbox.items.some((item) => item.state === 'active'), false);
});

test('ruleState and ruleLimit filter and slice after stable state-rank ordering; counts stay full', () => {
  const nodes = [
    rule('d-old', 'draft', { updatedAt: '2026-12-21T00:00:00.000Z' }),
    rule('d-new', 'draft', { updatedAt: '2026-12-23T00:00:00.000Z' }),
    rule('d-same-b', 'draft', { updatedAt: '2026-12-22T00:00:00.000Z' }),
    rule('d-same-a', 'draft', { updatedAt: '2026-12-22T00:00:00.000Z' }),
    rule('a-1', 'active', { revision: 2, updatedAt: '2026-12-24T00:00:00.000Z' }),
    rule('s-1', 'superseded', { revision: 3 }), rule('r-1', 'retired', { revision: 2 }),
  ];
  const { api } = makeEnv(nodes);
  const all = api.inbox();
  assert.deepEqual(all.rules.items.map((item) => item.id), ['d-new', 'd-same-a', 'd-same-b', 'd-old', 'a-1', 's-1', 'r-1']);
  assert.deepEqual(all.rules.counts, { draft: 4, active: 1, superseded: 1, retired: 1 });
  const draft = api.inbox({ ruleState: 'draft' });
  assert.equal(draft.rules.state, 'draft');
  assert.equal(draft.rules.total, 4);
  assert.equal(draft.rules.items.length, 4);
  assert.deepEqual(draft.rules.items.map((item) => item.id), ['d-new', 'd-same-a', 'd-same-b', 'd-old']);
  assert.deepEqual(draft.rules.counts, { draft: 4, active: 1, superseded: 1, retired: 1 });
  const sliced = api.inbox({ ruleState: 'draft', ruleLimit: 2 });
  assert.equal(sliced.rules.total, 4);
  assert.deepEqual(sliced.rules.items.map((item) => item.id), ['d-new', 'd-same-a']);
  assert.equal(sliced.rules.items.length, 2);
  assert.equal(api.inbox({ ruleState: 'retired' }).rules.total, 1);
  for (const bad of ['bogus', '', 'DRAFT', null, 1, {}]) assert.throws(() => api.inbox({ ruleState: bad }), vErr('VIEW_INVALID'), 'ruleState ' + String(bad));
  for (const bad of [0, 501, 1.5, NaN, Infinity, '1', null, true, {}]) assert.throws(() => api.inbox({ ruleLimit: bad }), vErr('VIEW_INVALID'), 'ruleLimit ' + String(bad));
  assert.equal(api.inbox({ ruleLimit: 1 }).rules.items.length, 1);
  assert.equal(api.inbox({ ruleLimit: 500 }).rules.items.length, 7);
});

test('rules items expose full text, state actions, deterministic optional fields, and fresh copies', () => {
  const long = '规则正文'.repeat(100) + '完整结尾';
  const nodes = [rule('r-draft', 'draft', { data: { text: long, conditional: false } }), rule('r-active', 'active', { revision: 2 }), rule('r-superseded', 'superseded', { revision: 3 }), rule('r-retired', 'retired', { revision: 2 })];
  const snapshot = JSON.stringify(nodes);
  const { api } = makeEnv(nodes);
  const items = api.inbox().rules.items;
  const byId = new Map(items.map((item) => [item.id, item]));
  assert.deepEqual(byId.get('r-draft').actions, ['activate', 'retire']);
  assert.deepEqual(byId.get('r-active').actions, ['retire']);
  assert.deepEqual(byId.get('r-superseded').actions, []);
  assert.deepEqual(byId.get('r-retired').actions, []);
  assert.equal(byId.get('r-draft').text, long);
  assert.equal(byId.get('r-draft').excerpt.length, 241);
  assert.ok(byId.get('r-draft').excerpt.endsWith('…'));
  assert.equal(byId.get('r-draft').conditional, false);
  assert.equal(byId.get('r-draft').scope, 'project');
  assert.equal(byId.get('r-draft').environment, 'production');
  assert.equal(byId.get('r-draft').validFrom, '2026-12-26T00:00:00Z');
  assert.equal(byId.get('r-draft').validUntil, '2027-12-26T00:00:00Z');
  const plain = makeEnv([rule('r-min', 'draft', { data: { scope: undefined, environment: undefined, conditional: undefined, validFrom: undefined, validUntil: undefined } })]).api.inbox().rules.items[0];
  assert.equal(plain.scope, null); assert.equal(plain.environment, null); assert.equal(plain.validFrom, null); assert.equal(plain.validUntil, null); assert.equal(plain.conditional, false);
  const draft = byId.get('r-draft'); draft.title = 'hacked'; draft.actions.push('hacked'); draft.text = 'hacked'; draft.confirmationDigest = 'hacked';
  assert.equal(JSON.stringify(nodes), snapshot, 'mutating the DTO must not touch graph nodes');
  const again = api.inbox().rules.items.find((item) => item.id === 'r-draft');
  assert.notEqual(again.title, 'hacked'); assert.equal(again.actions.includes('hacked'), false); assert.equal(again.text, long);
});

test('confirmationDigest is computed from current typeId/schemaVersion/data and never stored in rule data', () => {
  const node = rule('r-digest', 'draft');
  const { api } = makeEnv([node]);
  const item = api.inbox().rules.items[0];
  assert.equal(item.confirmationDigest, FIXED_DIGEST);
  assert.equal(item.confirmationDigest, digestOf(node));
  assert.match(item.confirmationDigest, /^[0-9a-f]{64}$/);
  assert.equal(Object.hasOwn(node.data, 'confirmationDigest'), false);
  assert.equal(JSON.stringify(node.data).includes('confirmationDigest'), false);
  const before = item.confirmationDigest;
  item.confirmationDigest = 'f'.repeat(64);
  assert.equal(api.inbox().rules.items[0].confirmationDigest, before);
});

test('active confirmation is projected only from the exact deterministic envelope, reviewer/time, revision and current digest', () => {
  const good = rule('r-good', 'active', { revision: 2 });
  const auto = rule('r-auto', 'active', { revision: 2 });
  const plain = rule('r-plain', 'active', { revision: 2 });
  const corrupt = rule('r-corrupt', 'active', { revision: 2 });
  const mismatch = rule('r-mismatch', 'active', { revision: 2 });
  const rejected = rule('r-rejected', 'active', { revision: 2 });
  const goodReview = signedReview(good, { reviewer: 'alice', createdAt: '2026-12-27T01:02:03.000Z' });
  const reviews = [
    goodReview,
    { id: 'auto-1', nodeId: auto.id, decision: 'approve', reviewer: 'auto-governor:policy', note: 'auto approved', createdAt: ISO },
    { id: 'plain-1', nodeId: plain.id, decision: 'approve', reviewer: 'someone', note: 'looks fine', createdAt: ISO },
    { id: 'corrupt-1', nodeId: corrupt.id, decision: 'approve', reviewer: 'someone', note: '{broken', createdAt: ISO },
    signedReview(mismatch, { digest: '0'.repeat(64) }),
    signedReview(rejected, { decision: 'reject', reviewer: 'alice' }),
  ];
  const { api } = makeEnv([good, auto, plain, corrupt, mismatch, rejected], { reviews });
  const items = new Map(api.inbox().rules.items.map((item) => [item.id, item]));
  assert.deepEqual(items.get('r-good').confirmation, { reviewer: 'alice', confirmedAt: '2026-12-27T01:02:03.000Z', draftRevision: 1 });
  for (const id of ['r-auto', 'r-plain', 'r-corrupt', 'r-mismatch', 'r-rejected']) assert.equal(items.get(id).confirmation, null, id + ' must not be treated as a confirmed version');
  assert.equal(JSON.stringify(api.inbox().rules.items).includes('auto-governor:policy'), false);
});

test('inbox projection is read-only, pending totals exclude active rules, controls stays switches-only, capabilities track rule switches', () => {
  const draft = rule('r-draft', 'draft');
  const active = rule('r-active', 'active', { revision: 2 });
  const nodes = [draft, active];
  const { api } = makeEnv(nodes, { reviews: [signedReview(active)], switches: [{ id: 'rule.review', enabled: false }, { id: 'rule.lifecycle', enabled: true }] });
  const before = JSON.stringify(nodes);
  const inbox = api.inbox();
  assert.equal(inbox.total, 1);
  assert.deepEqual(inbox.items.map((item) => item.id), ['r-draft']);
  assert.deepEqual(inbox.rules.capabilities, { canActivate: false, canRetire: true, canCapture: false });
  assert.equal(api.inbox({}).rules.items.find((item) => item.id === 'r-active').confirmation.reviewer, 'alice');
  assert.equal(JSON.stringify(nodes), before);
  const controls = api.controls();
  assert.equal(Object.hasOwn(controls, 'rules'), false);
  assert.deepEqual(Object.keys(controls).sort(), ['disabled', 'enabled', 'generatedAt', 'switches']);
  const off = makeEnv(nodes, { switches: [] }).api.inbox().rules.capabilities;
  assert.deepEqual(off, { canActivate: false, canRetire: false, canCapture: false });
  const both = makeEnv(nodes, { switches: [{ id: 'rule.review', enabled: true }, { id: 'rule.lifecycle', enabled: true }] }).api.inbox().rules.capabilities;
  assert.deepEqual(both, { canActivate: true, canRetire: true, canCapture: false });
});
