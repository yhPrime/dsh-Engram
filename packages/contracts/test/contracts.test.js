import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  BLOB_REF_SCHEMA,
  BLOB_REF_REQUIRED_FIELDS,
  CONTENT_CONTRACT,
  CONTENT_PORT_METHODS,
  K1_CONTRACTS,
  STORAGE_CONTRACT,
  STORAGE_PORT_METHODS,
  resolveDataRoot,
  validateBlobRef,
} from '../src/index.js';
import { createKernel } from '../../engram-kernel/src/index.js';

const DIGEST = 'a'.repeat(64);

test('blob reference schema and validator accept only the canonical fields', () => {
  assert.deepEqual([...BLOB_REF_REQUIRED_FIELDS], ['algorithm', 'digest', 'size']);
  assert.ok(Object.isFrozen(BLOB_REF_SCHEMA));
  assert.ok(Object.isFrozen(BLOB_REF_SCHEMA.properties));
  assert.deepEqual(validateBlobRef({ algorithm: 'sha256', digest: DIGEST, size: 0 }), []);
  assert.deepEqual(validateBlobRef({ algorithm: 'sha256', digest: DIGEST, size: Number.MAX_SAFE_INTEGER }), []);
  const bad = [
    null, undefined, 0, 'x', [],
    { algorithm: 'sha1', digest: DIGEST, size: 0 },
    { algorithm: 'sha256', digest: DIGEST, size: -1 },
    { algorithm: 'sha256', digest: DIGEST, size: 1.5 },
    { algorithm: 'sha256', digest: DIGEST, size: Number.MAX_SAFE_INTEGER + 1 },
    { algorithm: 'sha256', digest: DIGEST.toUpperCase(), size: 0 },
    { algorithm: 'sha256', digest: 'a'.repeat(63), size: 0 },
    { algorithm: 'sha256', digest: DIGEST, size: 0, extra: true },
  ];
  for (const value of bad) assert.ok(validateBlobRef(value).length > 0, JSON.stringify(value));
});

test('K1 contract descriptors are frozen and can be registered in a kernel', async () => {
  assert.deepEqual(STORAGE_CONTRACT, { id: 'engram.storage.sqlite', version: '1.0.0' });
  assert.deepEqual(CONTENT_CONTRACT, { id: 'engram.storage.content', version: '1.0.0' });
  assert.equal(K1_CONTRACTS.length, 2);
  assert.ok(Object.isFrozen(K1_CONTRACTS));
  assert.deepEqual([...STORAGE_PORT_METHODS], ['transaction', 'migrate', 'backupTo', 'exec', 'prepare', 'run', 'get', 'all', 'close']);
  assert.deepEqual([...CONTENT_PORT_METHODS], ['putBlob', 'readBlob', 'statBlob', 'blobPath']);
  assert.ok(Object.isFrozen(STORAGE_PORT_METHODS));
  assert.ok(Object.isFrozen(CONTENT_PORT_METHODS));
  const kernel = createKernel();
  try {
    assert.deepEqual(kernel.contracts.define(STORAGE_CONTRACT), STORAGE_CONTRACT);
    assert.deepEqual(kernel.contracts.define(CONTENT_CONTRACT), CONTENT_CONTRACT);
    assert.equal(kernel.contracts.size, 2);
  } finally {
    await kernel.dispose();
  }
});

test('resolveDataRoot follows explicit > DSH_HOME > home fallback without touching the disk', () => {
  const explicit = path.join(process.cwd(), 'explicit-root');
  assert.equal(resolveDataRoot({ dataRoot: explicit, env: { DSH_HOME: path.join(process.cwd(), 'env-root') } }), explicit);
  assert.equal(resolveDataRoot({ env: { DSH_HOME: path.join(process.cwd(), 'env-root') }, homeDir: path.join(process.cwd(), 'home') }),
    path.join(process.cwd(), 'env-root', 'engram'));
  assert.equal(resolveDataRoot({ env: {}, homeDir: path.join(process.cwd(), 'home') }),
    path.join(process.cwd(), 'home', '.dsh', 'engram'));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: '   ' }, homeDir: path.join(process.cwd(), 'home') }),
    path.join(process.cwd(), 'home', '.dsh', 'engram'));
  assert.throws(() => resolveDataRoot({ dataRoot: '   ' }), TypeError);
  assert.throws(() => resolveDataRoot({ env: {}, homeDir: '' }), TypeError);
});
