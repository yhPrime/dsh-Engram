// plan: K3 adversarial tests for feature-switch-hub: contract/method snapshot, migration v3
// and storage constraints, registration events, dependency cascade (diamond + deep chain),
// persistence/reopen with unknown rows, prototype-named and non-string ids, listener isolation,
// detached snapshots, failed-write consistency and kernel DI ordering.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore, sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { FeatureSwitchManifest, createKernel } from '../../../engram-kernel/src/index.js';
import { FEATURE_SWITCH_HUB_METHODS } from 'engram-contracts';
import {
  FeatureSwitchHub, FeatureSwitchError, FEATURE_SWITCH_MIGRATION,
  featureSwitchHubPlugin, FEATURE_SWITCH_HUB_SERVICE,
} from '../src/index.js';

const switchError = (code) => (error) => error instanceof FeatureSwitchError && error.code === code;
const entry = (id, extra = {}) => ({
  id, title: 'Title ' + id, owner: 'tests', default: false,
  effect: { frontend: 'controls.' + id, backend: 'guard.' + id }, ...extra,
});
const countOverrides = (store) => store.get('SELECT count(*) AS n FROM feature_switch_overrides').n;
const stateOf = (hub) => Object.fromEntries(hub.snapshot().map((item) => [item.id, item.enabled]));
const BASE_ENTRIES = [
  entry('base.feature'),
  entry('child.feature', { default: true, dependsOn: ['base.feature'] }),
];

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-switch-adv-'));
  const store = new SqliteStore({ dataRoot: root });
  store.migrate([FEATURE_SWITCH_MIGRATION]);
  const manifest = new FeatureSwitchManifest();
  const hub = new FeatureSwitchHub({ store, manifest });
  t.after(() => {
    try { store.close(); } catch { /* closed by the test */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { root, store, manifest, hub };
}

test('K3 hub contract: frozen method list matches the prototype, migration v3 and table constraints hold', (t) => {
  const { store } = setup(t);
  assert.equal(FEATURE_SWITCH_HUB_METHODS.length, 7);
  assert.ok(Object.isFrozen(FEATURE_SWITCH_HUB_METHODS));
  assert.deepEqual([...FEATURE_SWITCH_HUB_METHODS], ['register', 'get', 'isEnabled', 'setEnabled', 'clearOverride', 'snapshot', 'onChange']);
  assert.deepEqual(
    Object.getOwnPropertyNames(FeatureSwitchHub.prototype).sort(),
    ['constructor', ...FEATURE_SWITCH_HUB_METHODS].sort(),
    'the public prototype must be exactly the frozen contract method list',
  );
  for (const method of FEATURE_SWITCH_HUB_METHODS) assert.equal(typeof FeatureSwitchHub.prototype[method], 'function', method);

  assert.equal(FEATURE_SWITCH_MIGRATION.version, 3);
  assert.equal(FEATURE_SWITCH_MIGRATION.name, 'feature-switch-v0');
  assert.ok(Object.isFrozen(FEATURE_SWITCH_MIGRATION));
  assert.deepEqual(store.migrate([FEATURE_SWITCH_MIGRATION]), { applied: [], skipped: [3] });
  const columns = store.all('PRAGMA table_info(feature_switch_overrides)');
  assert.deepEqual(columns.map((c) => [c.name, c.type, c.notnull, c.pk]), [
    ['switch_id', 'TEXT', 0, 1], ['value', 'INTEGER', 1, 0], ['updated_at', 'TEXT', 1, 0],
  ]);
  const stamp = new Date().toISOString();
  const insert = (id, value, at = stamp) => store.run('INSERT INTO feature_switch_overrides (switch_id, value, updated_at) VALUES (?, ?, ?)', id, value, at);
  assert.throws(() => insert('bad.check', 2), /CHECK constraint failed/);
  assert.throws(() => insert('bad.null', null), /NOT NULL constraint failed/);
  insert('raw.ok', 1);
  assert.throws(() => insert('raw.ok', 0), /UNIQUE constraint failed: feature_switch_overrides\.switch_id/);
  assert.equal(countOverrides(store), 1);

  assert.equal(featureSwitchHubPlugin.name, 'feature-switch-hub');
  assert.deepEqual(featureSwitchHubPlugin.inject, ['kernel', 'sqliteStore']);
  assert.equal(typeof featureSwitchHubPlugin.apply, 'function');
  assert.equal(FEATURE_SWITCH_HUB_SERVICE, 'featureSwitches');
});

test('registration emits the normalized snapshot exactly once and rejected registrations emit and mutate nothing', (t) => {
  const { hub, store } = setup(t);
  hub.register(entry('base.feature'));
  const seen = [];
  const off = hub.onChange((change) => seen.push(change));
  const normalized = hub.register(entry('child.feature', { default: true, dependsOn: ['base.feature'] }));
  assert.deepEqual(seen, [hub.snapshot().find((item) => item.id === 'child.feature')]);
  assert.equal(normalized, hub.get('child.feature'));
  assert.ok(Object.isFrozen(normalized));
  assert.ok(Object.isFrozen(normalized.dependsOn));
  assert.ok(Object.isFrozen(normalized.effect));
  const before = hub.snapshot();
  const sameAgain = hub.register(entry('child.feature', { default: true, dependsOn: ['base.feature'] }));
  assert.equal(sameAgain, normalized, 're-registering the same definition returns the existing frozen entry');
  assert.equal(hub.register(entry('base.feature')), hub.get('base.feature'), 'an omitted dependsOn equals []');
  assert.equal(seen.length, 1, 'idempotent re-registration emits nothing');
  assert.throws(() => hub.register(entry('child.feature')), switchError('SWITCH_CONFLICT'), 'changed default/dependency conflicts');
  assert.throws(() => hub.register(entry('child.feature', { title: 'Renamed', default: true, dependsOn: ['base.feature'] })), switchError('SWITCH_CONFLICT'), 'changed title conflicts');
  assert.throws(() => hub.register(entry('child.feature', { default: true, dependsOn: ['base.feature'], owner: 'other' })), switchError('SWITCH_CONFLICT'), 'changed owner conflicts');
  assert.throws(() => hub.register(entry('child.feature', { default: true, dependsOn: ['base.feature'], effect: { frontend: 'x', backend: 'y' } })), switchError('SWITCH_CONFLICT'), 'changed effect conflicts');
  assert.throws(() => hub.register(entry('child.feature', { default: true, dependsOn: [] })), switchError('SWITCH_CONFLICT'), 'changed dependencies conflict');
  assert.throws(() => hub.register(entry('child.feature', { default: true, dependsOn: ['base.feature'], title: '  ' })), (e) => e.code === 'FEATURE_SWITCH_INVALID', 'a same-id malformed definition is rejected by manifest validation before duplicate/conflict handling');
  assert.throws(() => hub.register(entry('child.feature', { default: true, dependsOn: new Array(1) })), (e) => e.code === 'FEATURE_SWITCH_INVALID', 'sparse dependsOn must not slip through idempotent comparison');
  assert.throws(() => hub.register(entry('orphan.feature', { dependsOn: ['missing.feature'] })), (e) => e.code === 'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.throws(() => hub.register(entry('self.feature', { dependsOn: ['self.feature'] })), (e) => e.code === 'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.throws(() => hub.register(entry('bad.id', { default: 'yes' })), (e) => e.code === 'FEATURE_SWITCH_INVALID');
  assert.throws(() => hub.register(entry('Bad.Id')), (e) => e.code === 'FEATURE_SWITCH_INVALID');
  assert.throws(() => hub.register(null), (e) => e.code === 'FEATURE_SWITCH_INVALID');
  assert.equal(seen.length, 1, 'failed registrations must not emit');
  assert.equal(countOverrides(store), 0);
  assert.deepEqual(hub.snapshot(), before);
  off();
});

test('optional group metadata passes through describe/snapshot, is compared for idempotent registration and stays absent on legacy entries', (t) => {
  const { hub } = setup(t);
  const plain = hub.register(entry('plain.feature'));
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'group'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(hub.get('plain.feature'), 'group'), false);
  const grouped = hub.register(entry('grouped.feature', { group: '知识处理/记忆' }));
  assert.equal(grouped.group, '知识处理/记忆');
  assert.equal(hub.get('grouped.feature').group, '知识处理/记忆');
  assert.equal(hub.snapshot().find((item) => item.id === 'grouped.feature').group, '知识处理/记忆');
  assert.equal(Object.prototype.hasOwnProperty.call(hub.snapshot().find((item) => item.id === 'plain.feature'), 'group'), false);
  assert.equal(hub.register(entry('grouped.feature', { group: '知识处理/记忆' })), grouped, 'identical group re-registration returns the existing entry');
  assert.throws(() => hub.register(entry('grouped.feature', { group: '知识处理/经验' })), switchError('SWITCH_CONFLICT'), 'changed group conflicts');
  assert.throws(() => hub.register(entry('grouped.feature')), switchError('SWITCH_CONFLICT'), 'an omitted group differs from a registered group');
  assert.equal(hub.setEnabled('grouped.feature', true).group, '知识处理/记忆');
  assert.equal(hub.clearOverride('grouped.feature').group, '知识处理/记忆');
  assert.equal(hub.snapshot().find((item) => item.id === 'grouped.feature').group, '知识处理/记忆');
});

test('dependency cascade resolves a diamond plus a deep chain from own overrides, and only the changed id emits', (t) => {
  const { hub } = setup(t);
  hub.register(entry('root', { default: true }));
  hub.register(entry('mid.a', { default: true, dependsOn: ['root'] }));
  hub.register(entry('mid.b', { default: false, dependsOn: ['root'] }));
  hub.register(entry('leaf', { default: true, dependsOn: ['mid.a', 'mid.b'] }));
  hub.register(entry('deep', { default: true, dependsOn: ['leaf'] }));
  assert.deepEqual(hub.snapshot().map((item) => item.id), ['deep', 'leaf', 'mid.a', 'mid.b', 'root']);
  assert.deepEqual(stateOf(hub), { deep: false, leaf: false, 'mid.a': true, 'mid.b': false, root: true });

  const events = [];
  const off = hub.onChange((change) => events.push({ id: change.id, override: change.override, enabled: change.enabled }));
  hub.setEnabled('mid.b', true);
  assert.deepEqual(events, [{ id: 'mid.b', override: true, enabled: true }], 'only the changed id emits even when dependents change');
  assert.deepEqual(stateOf(hub), { deep: true, leaf: true, 'mid.a': true, 'mid.b': true, root: true });

  hub.setEnabled('root', false);
  assert.deepEqual(events.at(-1), { id: 'root', override: false, enabled: false });
  assert.deepEqual(stateOf(hub), { deep: false, leaf: false, 'mid.a': false, 'mid.b': false, root: false });
  assert.equal(events.length, 2);

  hub.setEnabled('root', true);
  assert.deepEqual(stateOf(hub), { deep: true, leaf: true, 'mid.a': true, 'mid.b': true, root: true });
  hub.setEnabled('leaf', false);
  assert.deepEqual(stateOf(hub), { deep: false, leaf: false, 'mid.a': true, 'mid.b': true, root: true });
  hub.clearOverride('leaf');
  assert.deepEqual(stateOf(hub), { deep: true, leaf: true, 'mid.a': true, 'mid.b': true, root: true });
  hub.clearOverride('mid.b');
  assert.deepEqual(stateOf(hub), { deep: false, leaf: false, 'mid.a': true, 'mid.b': false, root: true });
  const closed = hub.snapshot().find((item) => item.id === 'leaf');
  assert.equal(closed.enabled, false);
  assert.equal(closed.override, null);
  assert.equal(closed.default, true);
  off();
});

test('overrides persist across close/reopen, and a persisted unknown id is inert until its switch is registered', (t) => {
  const { root, store, hub } = setup(t);
  hub.register(BASE_ENTRIES[0]);
  hub.register(BASE_ENTRIES[1]);
  hub.setEnabled('base.feature', true);
  hub.setEnabled('child.feature', false);
  store.close();

  const reopened = new SqliteStore({ dataRoot: root });
  try {
    assert.deepEqual(reopened.migrate([FEATURE_SWITCH_MIGRATION]), { applied: [], skipped: [3] });
    const manifest2 = new FeatureSwitchManifest();
    for (const item of BASE_ENTRIES) manifest2.register(item);
    const row = reopened.get('SELECT switch_id, value FROM feature_switch_overrides WHERE switch_id = ?', 'base.feature');
    assert.equal(typeof row.value, 'number');
    reopened.run('INSERT INTO feature_switch_overrides (switch_id, value, updated_at) VALUES (?, ?, ?)', 'future.flag', 1, new Date().toISOString());
    const hub2 = new FeatureSwitchHub({ store: reopened, manifest: manifest2 });
    assert.deepEqual(stateOf(hub2), { 'base.feature': true, 'child.feature': false });
    assert.equal(hub2.snapshot().find((item) => item.id === 'base.feature').override, true);
    assert.deepEqual(hub2.snapshot().map((item) => item.id), ['base.feature', 'child.feature'], 'unknown ids stay out of the snapshot');
    for (const op of [
      () => hub2.get('future.flag'),
      () => hub2.isEnabled('future.flag'),
      () => hub2.setEnabled('future.flag', false),
      () => hub2.clearOverride('future.flag'),
    ]) assert.throws(op, switchError('SWITCH_UNKNOWN'));
    assert.equal(countOverrides(reopened), 3, 'unknown persisted rows are kept and ignored');
    hub2.register(entry('future.flag'));
    assert.equal(hub2.isEnabled('future.flag'), true, 'a matching registration activates the persisted override');
    assert.equal(hub2.snapshot().find((item) => item.id === 'future.flag').override, true);
    hub2.clearOverride('future.flag');
    assert.equal(hub2.isEnabled('future.flag'), false);
    assert.equal(hub2.snapshot().find((item) => item.id === 'future.flag').override, null);
    assert.equal(countOverrides(reopened), 2);
  } finally {
    try { reopened.close(); } catch { /* already closed */ }
  }
});

test('unknown, prototype-named and non-string ids are rejected without touching overrides or listeners', (t) => {
  const { hub, store } = setup(t);
  hub.register(entry('base.feature'));
  const before = hub.snapshot();
  const events = [];
  hub.onChange((change) => events.push(change));
  const ids = ['missing', 'toString', 'constructor', 'hasOwnProperty', '__proto__', 'valueOf', 'prototype', '', '   ', 'Base.feature', 0, 1, null, undefined, {}, ['base.feature'], 5n];
  for (const id of ids) {
    assert.throws(() => hub.get(id), switchError('SWITCH_UNKNOWN'), 'get ' + String(id));
    assert.throws(() => hub.isEnabled(id), switchError('SWITCH_UNKNOWN'), 'isEnabled ' + String(id));
    assert.throws(() => hub.setEnabled(id, true), switchError('SWITCH_UNKNOWN'), 'setEnabled ' + String(id));
    assert.throws(() => hub.setEnabled(id, false), switchError('SWITCH_UNKNOWN'), 'setEnabled false ' + String(id));
    assert.throws(() => hub.clearOverride(id), switchError('SWITCH_UNKNOWN'), 'clearOverride ' + String(id));
  }
  assert.throws(() => hub.setEnabled('missing', 'yes'), switchError('SWITCH_UNKNOWN'), 'unknown id wins over bad value');
  for (const value of [0, 1, 'true', 'false', null, undefined, {}, [], new Boolean(true), 5n]) {
    assert.throws(() => hub.setEnabled('base.feature', value), switchError('SWITCH_VALUE_INVALID'), 'value ' + String(value));
  }
  for (const listener of [null, undefined, {}, 'fn', 1]) assert.throws(() => hub.onChange(listener), switchError('SWITCH_HUB_INVALID'));
  assert.equal(events.length, 0);
  assert.equal(countOverrides(store), 0);
  assert.deepEqual(hub.snapshot(), before);
  assert.deepEqual(hub.snapshot().map((item) => item.id), ['base.feature']);
});

test('onChange snapshots listeners, isolates throws, lets listeners unsubscribe and emits nothing for no-ops', (t) => {
  const { hub, store } = setup(t);
  hub.register(entry('base.feature'));
  const log = [];
  const self = [];
  hub.onChange((change) => {
    log.push('first:' + change.id);
    hub.onChange((late) => log.push('late:' + late.id));
  });
  hub.onChange(() => { throw new Error('bad listener must be isolated'); });
  let offSelf;
  offSelf = hub.onChange((change) => { self.push(change.id); offSelf(); });
  let offTemp;
  const temp = [];
  offTemp = hub.onChange((change) => temp.push(change.id));
  hub.onChange(() => offTemp());
  hub.setEnabled('base.feature', true);
  assert.deepEqual(log, ['first:base.feature']);
  assert.deepEqual(self, ['base.feature'], 'a listener that unsubscribes itself still sees the current event');
  assert.deepEqual(temp, ['base.feature'], 'a listener removed during emit still sees the current snapshot of listeners');
  hub.setEnabled('base.feature', false);
  assert.deepEqual(log, ['first:base.feature', 'first:base.feature', 'late:base.feature']);
  assert.deepEqual(self, ['base.feature'], 'self-unsubscribed listener is gone on the next event');
  assert.deepEqual(temp, ['base.feature'], 'listener removed during the previous emit receives nothing');
  const countBefore = log.length;
  hub.setEnabled('base.feature', false);
  assert.equal(log.length, countBefore, 'a repeated override value is a no-op and emits nothing');
  hub.setEnabled('base.feature', true);
  hub.clearOverride('base.feature');
  hub.clearOverride('base.feature');
  assert.equal(log.filter((item) => item === 'first:base.feature').length, 4, 'three real changes and one clear emit; repeated values and the second clear are silent');
  assert.equal(countOverrides(store), 0);
});

test('snapshot results are detached copies and a failed persistence write leaves the in-memory hub unchanged', (t) => {
  const { store, hub } = setup(t);
  hub.register(entry('base.feature'));
  hub.register(entry('child.feature', { default: true, dependsOn: ['base.feature'] }));
  const first = hub.snapshot();
  first[0].dependsOn.push('evil.feature');
  first[0].effect.frontend = 'mutated';
  first[0].title = 'mutated';
  first.pop();
  assert.deepEqual(hub.snapshot().map((item) => item.id), ['base.feature', 'child.feature']);
  assert.deepEqual(hub.snapshot()[1].dependsOn, ['base.feature']);
  assert.equal(hub.snapshot()[1].effect.frontend, 'controls.child.feature');
  const manifestEntry = hub.get('child.feature');
  assert.ok(Object.isFrozen(manifestEntry));
  assert.throws(() => { manifestEntry.dependsOn.push('evil.feature'); }, TypeError);
  assert.throws(() => hub.get('child.feature').dependsOn.push('evil.feature'), TypeError);

  store.close();
  assert.throws(() => hub.setEnabled('base.feature', true), /closed|STORE_CLOSED/i);
  assert.equal(hub.isEnabled('base.feature'), false, 'a failed write must not mutate the override cache');
  assert.equal(hub.snapshot().find((item) => item.id === 'base.feature').override, null);
  assert.equal(hub.isEnabled('child.feature'), false);
});

test('the plugin waits for its injected kernel and sqliteStore when registered first, then wires the shared manifest', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-switch-adv-kernel-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const handle = kernel.plugin(featureSwitchHubPlugin);
  const storeHandle = kernel.plugin(sqliteStorePlugin, { dataRoot: root });
  await storeHandle.whenReady();
  await handle.whenReady();
  const hub = kernel.ctx.get(FEATURE_SWITCH_HUB_SERVICE);
  assert.ok(hub instanceof FeatureSwitchHub);
  hub.register(entry('base.feature'));
  kernel.switches.register(entry('child.feature', { default: true, dependsOn: ['base.feature'] }));
  assert.equal(hub.get('child.feature'), kernel.switches.get('child.feature'));
  assert.equal(hub.isEnabled('child.feature'), false);
  hub.setEnabled('base.feature', true);
  assert.equal(hub.isEnabled('child.feature'), true);
  assert.equal(kernel.switches.size, 2);
  assert.deepEqual(kernel.ctx.sqliteStore.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 3, name: 'feature-switch-v0' },
  ]);
});
test('[REGRESSION] an owner plugin can re-apply after a dependency re-mount: an identical register is idempotent and stays active', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-switch-adv-remount-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  const hub = kernel.ctx.get(FEATURE_SWITCH_HUB_SERVICE);
  const ownerPlugin = {
    name: 'owner-feature',
    inject: [FEATURE_SWITCH_HUB_SERVICE],
    apply(ctx) {
      ctx[FEATURE_SWITCH_HUB_SERVICE].register(entry('owner.base', { default: true }));
      ctx[FEATURE_SWITCH_HUB_SERVICE].register(entry('owner.child', { default: true, dependsOn: ['owner.base'] }));
    },
  };
  const first = kernel.plugin(ownerPlugin);
  await first.whenReady();
  assert.equal(first.state, 'active');
  assert.equal(hub.isEnabled('owner.child'), true);
  hub.setEnabled('owner.child', false);
  const events = [];
  const off = hub.onChange((change) => events.push(change.id));
  assert.equal(hub.register(entry('owner.base', { default: true })), hub.get('owner.base'));
  assert.deepEqual(events, [], 're-applying an identical definition emits nothing');
  await first.dispose();
  assert.equal(kernel.ctx.get(FEATURE_SWITCH_HUB_SERVICE), hub, 'disposing the owner must not dispose the hub');
  assert.equal(kernel.switches.size, 2);
  const remounted = kernel.plugin(ownerPlugin);
  await remounted.whenReady();
  assert.equal(remounted.state, 'active', 'the re-applied owner must become active again');
  assert.equal(kernel.switches.size, 2, 're-apply must not duplicate the owner switches');
  assert.equal(hub.isEnabled('owner.base'), true);
  assert.equal(hub.isEnabled('owner.child'), false, 'the persisted override survives the owner re-apply');
  assert.equal(hub.snapshot().find((item) => item.id === 'owner.child').override, false);
  assert.deepEqual(events, [], 'the whole re-apply emits no change events');
  off();
});
