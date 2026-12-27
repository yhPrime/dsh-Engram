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

test('optional group metadata is schema-validated, trimmed of no key when absent and frozen when present', () => {
  assert.deepEqual(FEATURE_SWITCH_SCHEMA.properties.group, { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S' });
  assert.equal(FEATURE_SWITCH_REQUIRED_FIELDS.includes('group'), false);
  assert.deepEqual(validateSwitchEntry(entry({ group: '知识处理/记忆' })), []);
  assert.deepEqual(validateSwitchEntry(entry({ group: '界面与星图/技能/外部技能' })), []);
  for (const group of ['', '   ', 42, null, ['a'], 'a'.repeat(257), 'bad\u0000group', 'bad\ngroup', 'bad\tgroup']) {
    assert.notDeepEqual(validateSwitchEntry(entry({ group })), [], 'invalid group: ' + JSON.stringify(group));
  }
  const manifest = new FeatureSwitchManifest();
  const plain = manifest.register(entry());
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'group'), false, 'legacy entries keep the exact old shape');
  const grouped = manifest.register(entry({ id: 'memory.grouped', group: '知识处理/记忆' }));
  assert.equal(grouped.group, '知识处理/记忆');
  assert.ok(Object.isFrozen(grouped));
  assert.throws(() => manifest.register(entry({ id: 'memory.bad-group', group: '   ' })), (error) => {
    assert.equal(error.code, 'FEATURE_SWITCH_INVALID');
    assert.ok(error.details.issues.some((issue) => issue.includes('group')));
    return true;
  });
});
