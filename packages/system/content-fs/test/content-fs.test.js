import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContentFs, ContentFsError, contentFsPlugin, CONTENT_FS_SERVICE } from '../src/index.js';
import { CONTENT_PORT_METHODS, validateBlobRef } from 'engram-contracts';
import { createKernel } from '../../../engram-kernel/src/index.js';

const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const SHA_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA_ZERO = '0'.repeat(64);

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-content-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function newStore(t) {
  const root = tempRoot(t);
  return { root, content: new ContentFs({ dataRoot: root }) };
}

test('putBlob writes immutable content-addressed bytes and returns a valid frozen BlobRef', (t) => {
  const { root, content } = newStore(t);
  const ref = content.putBlob('abc');
  assert.deepEqual(ref, { algorithm: 'sha256', digest: SHA_ABC, size: 3 });
  assert.ok(Object.isFrozen(ref));
  assert.deepEqual(validateBlobRef(ref), []);
  const expectedPath = path.join(root, 'raw', 'blobs', 'sha256', 'ba', '78', SHA_ABC);
  assert.equal(content.blobPath(SHA_ABC), expectedPath);
  assert.equal(fs.readFileSync(expectedPath, 'utf8'), 'abc');
  assert.deepEqual(content.readBlob(SHA_ABC), Buffer.from('abc'));
  assert.deepEqual(content.readBlob(ref), Buffer.from('abc'));
  assert.deepEqual(content.statBlob(SHA_ABC), ref);
  assert.equal(fs.readdirSync(path.dirname(expectedPath)).some((name) => name.startsWith('.tmp-')), false);
  for (const method of CONTENT_PORT_METHODS) assert.equal(typeof content[method], 'function', method);
});

test('putBlob handles empty, UTF-8 and binary inputs with known SHA-256 vectors', (t) => {
  const { content } = newStore(t);
  assert.deepEqual(content.putBlob(''), { algorithm: 'sha256', digest: SHA_EMPTY, size: 0 });
  assert.deepEqual(content.readBlob(SHA_EMPTY), Buffer.alloc(0));
  const bytes = Uint8Array.from([0, 1, 2, 255, 128]);
  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  const ref = content.putBlob(bytes);
  assert.equal(ref.digest, expectedDigest);
  assert.equal(ref.size, 5);
  assert.deepEqual([...content.readBlob(ref)], [0, 1, 2, 255, 128]);
  const view = new Uint8Array(bytes.buffer, 1, 2);
  const viewRef = content.putBlob(view);
  assert.equal(viewRef.digest, createHash('sha256').update(Buffer.from([1, 2])).digest('hex'));
  assert.deepEqual([...content.readBlob(viewRef)], [1, 2]);
});

test('duplicate put is idempotent and does not rewrite the stored bytes', (t) => {
  const { content } = newStore(t);
  const first = content.putBlob('same');
  const target = content.blobPath(first.digest);
  const before = fs.statSync(target).mtimeMs;
  const second = content.putBlob(Buffer.from('same'));
  assert.deepEqual(second, first);
  assert.equal(fs.statSync(target).mtimeMs, before);
  assert.equal(fs.readdirSync(path.dirname(target)).filter((name) => !name.startsWith('.')).length, 1);
});

test('readBlob and putBlob reject corrupted stored content and stale reference sizes', (t) => {
  const { content } = newStore(t);
  const ref = content.putBlob('abc');
  fs.writeFileSync(content.blobPath(ref.digest), 'abd');
  assert.throws(() => content.readBlob(ref), (error) => error instanceof ContentFsError && error.code === 'BLOB_CORRUPT');
  assert.throws(() => content.putBlob('abc'), (error) => error instanceof ContentFsError && error.code === 'BLOB_CORRUPT');
  assert.equal(fs.readFileSync(content.blobPath(ref.digest), 'utf8'), 'abd', 'put must not overwrite corrupt bytes');
  const { content: fresh } = newStore(t);
  const real = fresh.putBlob('abc');
  assert.throws(() => fresh.readBlob({ ...real, size: 4 }), (error) => error.code === 'BLOB_CORRUPT');
  assert.throws(() => fresh.statBlob({ ...real, size: 4 }), (error) => error.code === 'BLOB_CORRUPT');
});

test('missing blobs are distinct from corrupt blobs and invalid input/paths are rejected', (t) => {
  const { content } = newStore(t);
  assert.throws(() => content.readBlob(SHA_ZERO), (error) => error instanceof ContentFsError && error.code === 'BLOB_NOT_FOUND');
  assert.equal(content.statBlob(SHA_ZERO), undefined);
  for (const bad of ['', '../x', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), 42, null, undefined]) {
    assert.throws(() => content.readBlob(bad), (error) => error.code === 'BLOB_REF_INVALID', String(bad));
  }
  for (const bad of ['../' + 'a'.repeat(61), 'a'.repeat(64).toUpperCase(), 'a'.repeat(63), null]) {
    assert.throws(() => content.blobPath(bad), (error) => error.code === 'BLOB_DIGEST_INVALID', String(bad));
  }
  for (const bad of [42, null, undefined, {}, () => {}]) {
    assert.throws(() => content.putBlob(bad), (error) => error instanceof ContentFsError && error.code === 'BLOB_INVALID_INPUT');
  }
  assert.throws(() => content.readBlob({ algorithm: 'sha1', digest: SHA_ABC, size: 3 }), (error) => error.code === 'BLOB_REF_INVALID');
  assert.throws(() => content.readBlob({ algorithm: 'sha256', digest: SHA_ABC, size: -1 }), (error) => error.code === 'BLOB_REF_INVALID');
});

test('ContentFs validates options and computes paths below the blob root', (t) => {
  for (const options of [null, undefined, [], {}, { dataRoot: '' }, { dataRoot: 1 }]) {
    assert.throws(() => new ContentFs(options), (error) => error instanceof ContentFsError);
  }
  const root = tempRoot(t);
  const content = new ContentFs({ dataRoot: root });
  assert.equal(content.blobPath(SHA_ABC), path.join(root, 'raw', 'blobs', 'sha256', 'ba', '78', SHA_ABC));
  assert.equal(content.blobRoot, path.join(root, 'raw', 'blobs', 'sha256'));
});

test('contentFsPlugin provides contentFs in a kernel without touching unrelated data', async (t) => {
  const root = tempRoot(t);
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* already disposed */ } });
  const handle = kernel.plugin(contentFsPlugin, { dataRoot: root });
  await handle.whenReady();
  const content = kernel.ctx.get(CONTENT_FS_SERVICE);
  assert.ok(content instanceof ContentFs);
  const ref = content.putBlob('via-plugin');
  assert.equal(content.readBlob(ref).toString(), 'via-plugin');
  let injected;
  const consumer = kernel.plugin({ name: 'content-consumer', inject: [CONTENT_FS_SERVICE], apply(ctx) { injected = ctx[CONTENT_FS_SERVICE]; } });
  await consumer.whenReady();
  assert.equal(injected, content);
  await handle.dispose();
  assert.equal(kernel.ctx.get(CONTENT_FS_SERVICE), undefined);
});
