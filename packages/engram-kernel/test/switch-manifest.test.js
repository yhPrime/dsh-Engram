import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FeatureSwitchManifest,
  FEATURE_SWITCH_REQUIRED_FIELDS,
  FEATURE_SWITCH_SCHEMA,
  KernelError,
  validateSwitchEntry,
} from '../src/index.js';

const entry = (overrides = {}) => ({
  id: 'memory.inject',
  title: 'Memory injection',
  owner: 'memory-pack',
  default: false,
  effect: { frontend: 'controls.memory.inject', backend: 'disclosure-gate.memory' },
  ...overrides,
});

test('a valid switch requires default, owner and both enforcement points', () => {
  assert.deepEqual([...FEATURE_SWITCH_REQUIRED_FIELDS], ['id', 'title', 'owner', 'default', 'effect']);
  assert.deepEqual(FEATURE_SWITCH_SCHEMA.required, FEATURE_SWITCH_REQUIRED_FIELDS);
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.effect.required.length, 2);
  assert.deepEqual(validateSwitchEntry(entry()), []);
  const manifest = new FeatureSwitchManifest();
  const base = manifest.register(entry());
  const child = manifest.register(entry({ id: 'memory.inject.highlight', dependsOn: ['memory.inject'] }));
  assert.equal(base.effect.frontend, 'controls.memory.inject');
  assert.deepEqual(child.dependsOn, ['memory.inject']);
  assert.ok(Object.isFrozen(child));
  assert.ok(Object.isFrozen(child.effect));
  assert.equal(manifest.size, 2);
  assert.equal(manifest.get('memory.inject'), base);
});

test('missing or malformed fields are reported and rejected', () => {
  for (const [field, broken] of [
    ['id', entry({ id: 'Bad id' })],
    ['title', entry({ title: '' })],
    ['owner', entry({ owner: '' })],
    ['default', entry({ default: 'false' })],
    ['effect.frontend', entry({ effect: { backend: 'b' } })],
    ['effect.backend', entry({ effect: { frontend: 'f' } })],
  ]) {
    assert.ok(validateSwitchEntry(broken).some((issue) => issue.includes(field.split('.')[0])), field);
  }
  const manifest = new FeatureSwitchManifest();
  assert.throws(() => manifest.register(entry({ default: undefined })), (error) => {
    assert.ok(error instanceof KernelError);
    assert.equal(error.code, 'FEATURE_SWITCH_INVALID');
    assert.ok(error.details.issues.some((issue) => issue.includes('default')));
    return true;
  });
  assert.equal(manifest.size, 0);
});

test('duplicate ids and unknown/self dependencies are rejected without registering', () => {
  const manifest = new FeatureSwitchManifest();
  manifest.register(entry());
  assert.throws(() => manifest.register(entry()), (error) => error.code === 'FEATURE_SWITCH_DUPLICATE');
  assert.throws(() => manifest.register(entry({ id: 'memory.other', dependsOn: ['no.such'] })),
    (error) => error.code === 'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.throws(() => manifest.register(entry({ id: 'memory.self', dependsOn: ['memory.self'] })),
    (error) => error.code === 'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.equal(manifest.size, 1);
});

test('a dependency must already be registered; order matters', () => {
  const manifest = new FeatureSwitchManifest();
  assert.throws(() => manifest.register(entry({ id: 'child', dependsOn: ['parent'] })), /unknown switch parent/);
  manifest.register(entry({ id: 'parent' }));
  assert.equal(manifest.register(entry({ id: 'child', dependsOn: ['parent'] })).dependsOn[0], 'parent');
});
