import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore, sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { FeatureSwitchManifest, createKernel } from '../../../engram-kernel/src/index.js';
import { FeatureSwitchHub, FeatureSwitchError, FEATURE_SWITCH_MIGRATION, featureSwitchHubPlugin, FEATURE_SWITCH_HUB_SERVICE } from '../src/index.js';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-switch-'));
  const store = new SqliteStore({ dataRoot: root });
  store.migrate([FEATURE_SWITCH_MIGRATION]);
  const manifest = new FeatureSwitchManifest();
  const hub = new FeatureSwitchHub({ store, manifest });
  t.after(() => { try { store.close(); } catch { /* already closed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  return { root, store, manifest, hub };
}
const BASE = { id: 'base.feature', title: 'Base', owner: 'tests', default: false, effect: { frontend: 'controls.base', backend: 'base.guard' } };
const CHILD = { id: 'child.feature', title: 'Child', owner: 'tests', default: true, dependsOn: ['base.feature'], effect: { frontend: 'controls.child', backend: 'child.guard' } };
function switchError(code) { return (error) => error instanceof FeatureSwitchError && error.code === code; }

test('register delegates to the kernel manifest, defaults apply and snapshot has the full effective view', (t) => {
  const { hub } = setup(t);
  assert.equal(FEATURE_SWITCH_MIGRATION.version, 3);
  hub.register(BASE);
  hub.register(CHILD);
  assert.equal(hub.get('base.feature').default, false);
  assert.equal(hub.isEnabled('base.feature'), false);
  assert.equal(hub.isEnabled('child.feature'), false, 'child default true is overridden by disabled dependency');
  const snap = hub.snapshot();
  assert.deepEqual(snap.map((s) => s.id), ['base.feature', 'child.feature']);
  assert.deepEqual(snap[0], { id: 'base.feature', title: 'Base', owner: 'tests', default: false, enabled: false, override: null, effect: { frontend: 'controls.base', backend: 'base.guard' }, dependsOn: [] });
  assert.equal(snap[1].enabled, false);
  assert.deepEqual(snap[1].dependsOn, ['base.feature']);
});

test('overrides persist across a new hub, clear returns to default, and dependency changes cascade', (t) => {
  const { store, manifest, hub } = setup(t);
  hub.register(BASE); hub.register(CHILD);
  hub.setEnabled('base.feature', true);
  assert.equal(hub.isEnabled('base.feature'), true);
  assert.equal(hub.isEnabled('child.feature'), true);
  hub.setEnabled('child.feature', false);
  assert.equal(hub.isEnabled('child.feature'), false);
  const reopened = new FeatureSwitchHub({ store, manifest });
  assert.equal(reopened.isEnabled('base.feature'), true);
  assert.equal(reopened.isEnabled('child.feature'), false);
  assert.equal(reopened.snapshot().find((s) => s.id === 'base.feature').override, true);
  hub.setEnabled('base.feature', false);
  assert.equal(hub.isEnabled('child.feature'), false);
  hub.setEnabled('base.feature', true);
  assert.equal(hub.isEnabled('child.feature'), false, 'own false override remains');
  hub.clearOverride('child.feature');
  assert.equal(hub.isEnabled('child.feature'), true);
  assert.equal(hub.snapshot().find((s) => s.id === 'child.feature').override, null);
});

test('onChange receives effective changes, supports unsubscribe and isolates listener errors', (t) => {
  const { hub } = setup(t);
  hub.register(BASE);
  const seen = [];
  const off = hub.onChange((change) => seen.push(change));
  hub.onChange(() => { throw new Error('bad listener'); });
  hub.setEnabled('base.feature', true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].id, 'base.feature');
  assert.equal(seen[0].enabled, true);
  assert.equal(seen[0].override, true);
  hub.setEnabled('base.feature', true);
  assert.equal(seen.length, 1, 'same value is a no-op and emits nothing');
  off();
  hub.clearOverride('base.feature');
  assert.equal(seen.length, 1);
  assert.throws(() => hub.onChange(null), switchError('SWITCH_HUB_INVALID'));
});

test('invalid switches and invalid operations are rejected without touching overrides', (t) => {
  const { hub, store } = setup(t);
  hub.register(BASE);
  assert.throws(() => hub.isEnabled('missing'), switchError('SWITCH_UNKNOWN'));
  assert.throws(() => hub.get('missing'), switchError('SWITCH_UNKNOWN'));
  assert.throws(() => hub.setEnabled('missing', true), switchError('SWITCH_UNKNOWN'));
  assert.throws(() => hub.setEnabled('base.feature', 'yes'), switchError('SWITCH_VALUE_INVALID'));
  assert.throws(() => hub.clearOverride('missing'), switchError('SWITCH_UNKNOWN'));
  assert.equal(hub.register({ ...BASE }), hub.get('base.feature'), 'identical registration is idempotent after dependency remount');
  assert.throws(() => hub.register({ ...BASE, title: 'Changed definition' }), switchError('SWITCH_CONFLICT'));
  assert.throws(() => hub.register({ ...BASE, id: 'bad.dep', dependsOn: ['missing.dep'] }), (e) => e.code === 'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.equal(store.get('SELECT count(*) AS n FROM feature_switch_overrides').n, 0);
});

test('featureSwitchHubPlugin wires manifest, persistence and kernel DI; migration ledger is v3', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-switch-kernel-'));
  const kernel = createKernel();
  try {
    await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
    await kernel.plugin(featureSwitchHubPlugin).whenReady();
    const hub = kernel.ctx.get(FEATURE_SWITCH_HUB_SERVICE);
    assert.ok(hub instanceof FeatureSwitchHub);
    hub.register(BASE);
    kernel.switches.register(CHILD);
    assert.equal(hub.isEnabled('child.feature'), false);
    hub.setEnabled('base.feature', true);
    assert.equal(hub.isEnabled('child.feature'), true);
    assert.deepEqual(kernel.ctx.sqliteStore.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
      { version: 3, name: 'feature-switch-v0' },
    ]);
    let injected;
    const consumer = kernel.plugin({ name: 'switch-consumer', inject: [FEATURE_SWITCH_HUB_SERVICE], apply(ctx) { injected = ctx[FEATURE_SWITCH_HUB_SERVICE]; } });
    await consumer.whenReady();
    assert.equal(injected, hub);
  } finally {
    await kernel.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
test('idempotent comparison checks dependsOn by index (not a spoofed every) and rejects sparse input', (t) => {
  const { hub } = setup(t);
  hub.register({ ...BASE, id: 'dep.a', default: true });
  hub.register({ ...BASE, id: 'dep.b', default: true });
  hub.register({ ...BASE, id: 'child.every', default: true, dependsOn: ['dep.a'] });
  const spoofed = { ...BASE, id: 'child.every', default: true, dependsOn: ['dep.b'] };
  Object.defineProperty(spoofed.dependsOn, 'every', { value: () => true });
  assert.throws(() => hub.register(spoofed), switchError('SWITCH_CONFLICT'));
  assert.deepEqual(hub.get('child.every').dependsOn, ['dep.a']);
  assert.throws(() => hub.register({ ...BASE, id: 'child.every', default: true, dependsOn: new Array(1) }), (e) => e.code === 'FEATURE_SWITCH_INVALID');
});
