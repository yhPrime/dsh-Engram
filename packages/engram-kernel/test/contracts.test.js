import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ContractRegistry,
  KernelError,
  isVersionCompatible,
  parseVersion,
} from '../src/index.js';

test('parseVersion accepts only plain major.minor.patch versions', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 });
  assert.equal(parseVersion('1.2'), null);
  assert.equal(parseVersion('01.2.3'), null);
  assert.equal(parseVersion('1.2.3-beta'), null);
  assert.equal(parseVersion(12), null);
});

test('contract compatibility is same-major and at least the required version', () => {
  assert.equal(isVersionCompatible('1.2.0', '1.2.0'), true);
  assert.equal(isVersionCompatible('1.2.0', '1.2.4'), true);
  assert.equal(isVersionCompatible('1.2.0', '1.3.0'), true);
  assert.equal(isVersionCompatible('1.3.0', '1.2.9'), false);
  assert.equal(isVersionCompatible('1.2.0', '2.0.0'), false);
  assert.equal(isVersionCompatible('1.2.0', 'bad'), false);
});

test('ContractRegistry defines generic versions and rejects duplicates/invalid values', () => {
  const registry = new ContractRegistry();
  const contract = registry.define({ id: 'example.contract', version: '1.0.0', description: 'generic' });
  assert.equal(contract.id, 'example.contract');
  assert.equal(registry.size, 1);
  assert.equal(registry.get('example.contract'), contract);
  assert.ok(Object.isFrozen(contract));
  assert.throws(() => registry.define({ id: 'example.contract', version: '1.0.1' }), (error) => {
    assert.ok(error instanceof KernelError);
    assert.equal(error.code, 'CONTRACT_DUPLICATE');
    return true;
  });
  assert.throws(() => registry.define({ id: 'example.other', version: 'v1' }), /major\.minor\.patch/);
  assert.equal(registry.size, 1);
});
