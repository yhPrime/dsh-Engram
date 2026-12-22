// Adversarial tests for engram-content-fs (K1): SHA-256/ref matrix, atomic write
// failure cleanup, corruption, path confinement, idempotency, multi-process concurrency
// and plugin seams. All tests pin packages/system/content-fs/README.md and are green:
// the K1 adversarial round confirmed no defect in this package.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContentFs, ContentFsError, contentFsPlugin, CONTENT_FS_SERVICE } from '../src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const SHA_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function withCode(expected) {
  return (error) => {
    assert.ok(error instanceof ContentFsError, 'expected ContentFsError, got ' + (error && error.name) + ': ' + (error && error.message));
    assert.equal(error.code, expected);
    return true;
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-content-adv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, content: new ContentFs({ dataRoot: root }), base: path.join(root, 'raw', 'blobs', 'sha256') };
}

function walkFiles(directory) {
  const out = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(full);
    }
  };
  visit(directory);
  return out;
}

function runChildPut(root, text) {
  const moduleUrl = new URL('../src/index.js', import.meta.url).href;
  const script = 'import { ContentFs } from ' + JSON.stringify(moduleUrl) + ';'
    + ' const content = new ContentFs({ dataRoot: process.argv[1] });'
    + ' process.stdout.write(JSON.stringify(content.putBlob(process.argv[2])));';
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, root, text], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test('putBlob hashes every documented input representation identically and returns a frozen valid ref', (t) => {
  const { root, content } = fixture(t);
  const expected = { algorithm: 'sha256', digest: SHA_ABC, size: 3 };
  const padded = new Uint8Array([0, 97, 98, 99, 0]);
  const inputs = [
    'abc',
    Buffer.from('abc'),
    Uint8Array.from([97, 98, 99]),
    new TextEncoder().encode('abc'),
    Uint8Array.from([97, 98, 99]).buffer,
    padded.subarray(1, 4),
  ];
  for (const input of inputs) {
    const ref = content.putBlob(input);
    assert.deepEqual(ref, expected);
    assert.ok(Object.isFrozen(ref));
    assert.ok(!Object.isExtensible(ref));
    assert.deepEqual(content.readBlob(ref), Buffer.from('abc'));
  }
  for (const input of ['', Buffer.alloc(0), new Uint8Array(0), new ArrayBuffer(0)]) {
    assert.deepEqual(content.putBlob(input), { algorithm: 'sha256', digest: SHA_EMPTY, size: 0 });
  }
  assert.equal(content.readBlob(SHA_EMPTY).length, 0);
  const expectedFiles = [content.blobPath(SHA_ABC), content.blobPath(SHA_EMPTY)]
    .map((file) => path.relative(root, file)).sort();
  assert.deepEqual(walkFiles(root).map((file) => path.relative(root, file)).sort(), expectedFiles);
  for (const name of ['update', 'delete', 'remove', 'updateBlob', 'deleteBlob']) {
    assert.equal(typeof content[name], 'undefined', 'content-fs must expose no mutating/delete API: ' + name);
  }
});

test('blobPath is deterministic aa/bb/<digest>, stays below the blob root and never touches the disk', (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-content-adv-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const dataRoot = path.join(sandbox, 'not-created');
  const content = new ContentFs({ dataRoot });
  for (const digest of ['0'.repeat(64), 'f'.repeat(64), '0123456789abcdef'.repeat(4)]) {
    const resolved = content.blobPath(digest);
    assert.equal(resolved, path.join(dataRoot, 'raw', 'blobs', 'sha256', digest.slice(0, 2), digest.slice(2, 4), digest));
    assert.equal(path.relative(content.blobRoot, resolved), path.join(digest.slice(0, 2), digest.slice(2, 4), digest));
    assert.ok(!path.relative(content.blobRoot, resolved).startsWith('..'));
  }
  assert.equal(content.dataRoot, path.resolve(dataRoot));
  assert.equal(content.blobRoot, path.join(path.resolve(dataRoot), 'raw', 'blobs', 'sha256'));
  assert.equal(fs.existsSync(dataRoot), false);
  const missing = '0'.repeat(64);
  assert.throws(() => content.readBlob(missing), withCode('BLOB_NOT_FOUND'));
  assert.throws(() => content.readBlob({ algorithm: 'sha256', digest: missing, size: 0 }), withCode('BLOB_NOT_FOUND'));
  assert.equal(content.statBlob(missing), undefined);
  assert.equal(content.statBlob({ algorithm: 'sha256', digest: missing, size: 99 }), undefined);
  assert.equal(fs.existsSync(dataRoot), false, 'read misses must not create the data root');
});

test('readBlob/statBlob reject malformed digests and refs, blobPath uses BLOB_DIGEST_INVALID, and putBlob rejects bad input types', (t) => {
  const { content } = fixture(t);
  const valid = content.putBlob('ref-matrix');
  const badDigestStrings = [
    '', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64),
    valid.digest + ' ', ' ' + valid.digest, valid.digest + '\n',
    '../' + 'a'.repeat(61), '..' + path.sep + 'a'.repeat(61),
    '%2e%2e%2f' + 'a'.repeat(56), valid.digest + String.fromCharCode(0), '0x' + valid.digest, '😀'.repeat(32),
  ];
  const badRefs = [
    null, undefined, 0, 42, true, [], {}, () => {}, new String(valid.digest),
    { ...valid, algorithm: 'sha1' }, { ...valid, algorithm: 'SHA256' }, { ...valid, algorithm: undefined },
    { ...valid, digest: valid.digest.toUpperCase() }, { ...valid, digest: 'a'.repeat(63) }, { ...valid, digest: valid.digest.slice(1) },
    { algorithm: 'sha256', digest: valid.digest }, { algorithm: 'sha256', size: valid.size },
    { ...valid, size: -1 }, { ...valid, size: 1.5 }, { ...valid, size: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, size: '3' }, { ...valid, size: NaN }, { ...valid, size: Infinity },
    { ...valid, extra: true }, { ...valid, extra: undefined },
    JSON.parse('{"algorithm":"sha256","digest":"' + valid.digest + '","size":' + valid.size + ',"__proto__":1}'),
  ];
  for (const bad of [...badDigestStrings, ...badRefs]) {
    assert.throws(() => content.readBlob(bad), withCode('BLOB_REF_INVALID'), 'readBlob(' + String(bad) + ')');
    assert.throws(() => content.statBlob(bad), withCode('BLOB_REF_INVALID'), 'statBlob(' + String(bad) + ')');
  }
  for (const bad of [...badDigestStrings, null, undefined, 42, valid, new String(valid.digest)]) {
    assert.throws(() => content.blobPath(bad), withCode('BLOB_DIGEST_INVALID'), 'blobPath(' + String(bad) + ')');
  }
  for (const bad of [null, undefined, 42, true, {}, [], () => {}, new DataView(new ArrayBuffer(2)), new String('abc'), Symbol('x')]) {
    assert.throws(() => content.putBlob(bad), withCode('BLOB_INVALID_INPUT'), 'putBlob(' + String(bad) + ')');
  }
  assert.deepEqual(content.readBlob(valid.digest), Buffer.from('ref-matrix'));
  assert.deepEqual(content.readBlob(valid), Buffer.from('ref-matrix'));
  assert.deepEqual(content.statBlob(valid.digest), valid);
});

test('blob lookup only accepts files at the exact aa/bb/<digest> path; decoys elsewhere are never read', (t) => {
  const { root, content, base } = fixture(t);
  const payload = 'decoy-content';
  const digest = sha256(payload);
  const decoys = [
    path.join(base, digest),
    path.join(base, digest.slice(0, 2), digest),
    path.join(root, digest),
  ];
  for (const decoy of decoys) {
    fs.mkdirSync(path.dirname(decoy), { recursive: true });
    fs.writeFileSync(decoy, payload);
  }
  assert.throws(() => content.readBlob(digest), withCode('BLOB_NOT_FOUND'));
  assert.equal(content.statBlob(digest), undefined);
  const ref = content.putBlob(payload);
  assert.equal(ref.digest, digest);
  assert.equal(content.blobPath(digest), path.join(base, digest.slice(0, 2), digest.slice(2, 4), digest));
  assert.equal(content.readBlob(ref).toString(), payload);
  for (const decoy of decoys) assert.equal(fs.readFileSync(decoy, 'utf8'), payload, 'decoys must stay untouched');
});

test('corruption is detected on read, never overwritten by put, and statBlob stays metadata-only', (t) => {
  const { content } = fixture(t);
  const ref = content.putBlob('abcdef');
  const target = content.blobPath(ref.digest);
  for (const bytes of [Buffer.from('abcdeg'), Buffer.from('abcde'), Buffer.from('abcdefg'), Buffer.alloc(0)]) {
    fs.writeFileSync(target, bytes);
    assert.throws(() => content.readBlob(ref), withCode('BLOB_CORRUPT'));
    assert.throws(() => content.readBlob(ref.digest), withCode('BLOB_CORRUPT'));
  }
  fs.writeFileSync(target, 'abcdeg');
  assert.throws(() => content.putBlob('abcdef'), withCode('BLOB_CORRUPT'));
  assert.equal(fs.readFileSync(target, 'utf8'), 'abcdeg', 'putBlob must not repair or overwrite corrupt bytes');
  const stat = content.statBlob(ref);
  assert.deepEqual(stat, ref);
  assert.ok(Object.isFrozen(stat));
  assert.equal(typeof stat, 'object');
  assert.throws(() => content.statBlob({ ...ref, size: ref.size + 1 }), withCode('BLOB_CORRUPT'));
  fs.writeFileSync(target, 'abcdef');
  assert.equal(content.readBlob(ref).toString(), 'abcdef');
  for (const wrong of [ref.size - 1, ref.size + 1]) {
    assert.throws(() => content.readBlob({ ...ref, size: wrong }), withCode('BLOB_CORRUPT'));
  }
  assert.deepEqual(content.readBlob({ ...ref, size: ref.size }), Buffer.from('abcdef'));
  assert.deepEqual(content.readBlob(ref.digest), Buffer.from('abcdef'));
  assert.deepEqual(content.statBlob(ref.digest), ref);
});

test('putBlob is idempotent without rewriting, and returned buffers / input buffers are isolated from stored bytes', (t) => {
  const { content } = fixture(t);
  const input = Buffer.from('keep-me');
  const first = content.putBlob(input);
  input[0] = 0x58;
  assert.equal(content.readBlob(first).toString(), 'keep-me');
  const target = content.blobPath(first.digest);
  const before = fs.statSync(target);
  const second = content.putBlob('keep-me');
  assert.deepEqual(second, first);
  const after = fs.statSync(target);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.size, before.size);
  const got = content.readBlob(first);
  assert.ok(Buffer.isBuffer(got));
  assert.notEqual(got, content.readBlob(first));
  got.fill(0);
  assert.equal(content.readBlob(first).toString(), 'keep-me');
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(second));
  assert.equal(walkFiles(content.blobRoot).length, 1);
});

test('failed writes (write/fsync/rename) remove their temp file, leave no target and do not block later puts', (t) => {
  const { root, content } = fixture(t);
  const good = content.putBlob('pre-existing');
  const relativeFiles = () => walkFiles(root).map((file) => path.relative(root, file)).sort();
  const before = relativeFiles();
  assert.equal(before.length, 1);
  const originalWriteFileSync = fs.writeFileSync;
  const originalFsyncSync = fs.fsyncSync;
  const originalRenameSync = fs.renameSync;
  const cases = [
    {
      text: 'fail-write',
      message: 'injected write failure',
      patch() {
        fs.writeFileSync = function writePartial(fd, data, ...rest) {
          if (typeof fd === 'number') {
            originalWriteFileSync.call(fs, fd, Buffer.from(data).subarray(0, 1));
            throw new Error('injected write failure');
          }
          return originalWriteFileSync.call(fs, fd, data, ...rest);
        };
      },
      restore() { fs.writeFileSync = originalWriteFileSync; },
    },
    {
      text: 'fail-fsync',
      message: 'injected fsync failure',
      patch() { fs.fsyncSync = () => { throw new Error('injected fsync failure'); }; },
      restore() { fs.fsyncSync = originalFsyncSync; },
    },
    {
      text: 'fail-rename',
      message: 'injected rename failure',
      patch() { fs.renameSync = () => { throw new Error('injected rename failure'); }; },
      restore() { fs.renameSync = originalRenameSync; },
    },
  ];
  for (const item of cases) {
    item.patch();
    try {
      assert.throws(() => content.putBlob(item.text), new RegExp(item.message));
    } finally {
      item.restore();
    }
    assert.equal(fs.existsSync(content.blobPath(sha256(item.text))), false, item.text + ' must not leave a final blob');
    assert.deepEqual(relativeFiles(), before, item.text + ' must clean its temp file');
  }
  assert.equal(content.readBlob(good).toString(), 'pre-existing');
  const fresh = content.putBlob('after-failures');
  assert.equal(content.readBlob(fresh).toString(), 'after-failures');
});

test('concurrent processes converge on one immutable blob per digest with no temp leftovers', async (t) => {
  const { root, content } = fixture(t);
  const sharedText = 'same-content-from-many-processes';
  const results = await Promise.all(Array.from({ length: 4 }, () => runChildPut(root, sharedText)));
  for (const result of results) {
    assert.equal(result.code, 0, 'child failed: ' + result.stderr);
    assert.equal(result.signal, null);
  }
  const refs = results.map((result) => JSON.parse(result.stdout));
  const expected = content.putBlob(sharedText);
  for (const ref of refs) assert.deepEqual(ref, expected);
  assert.equal(walkFiles(content.blobRoot).length, 1);
  const differentTexts = Array.from({ length: 6 }, (_, index) => 'different-content-' + index);
  const more = await Promise.all(differentTexts.map((text) => runChildPut(root, text)));
  for (const result of more) {
    assert.equal(result.code, 0, 'child failed: ' + result.stderr);
    assert.equal(result.signal, null);
  }
  const moreRefs = more.map((result) => JSON.parse(result.stdout));
  for (const [index, ref] of moreRefs.entries()) {
    assert.equal(ref.digest, sha256(differentTexts[index]));
    assert.equal(ref.size, Buffer.byteLength(differentTexts[index]));
    assert.deepEqual(content.readBlob(ref), Buffer.from(differentTexts[index]));
  }
  const allFiles = walkFiles(root).map((file) => path.relative(root, file));
  assert.equal(allFiles.length, 7);
  assert.equal(allFiles.some((file) => file.includes('.tmp-')), false);
});

test('ContentFs rejects malformed options and creates no directory until a successful write', (t) => {
  for (const bad of [null, undefined, [], 'x', 42, {}, { dataRoot: '' }, { dataRoot: '   ' }, { dataRoot: 42 }, { dataRoot: null }]) {
    assert.throws(() => new ContentFs(bad), withCode('CONTENT_INVALID_OPTIONS'));
  }
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-content-adv-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const nested = path.join(sandbox, 'a', 'b', 'data');
  const content = new ContentFs({ dataRoot: nested });
  assert.equal(content.dataRoot, path.resolve(nested));
  assert.equal(fs.existsSync(nested), false);
  assert.throws(() => content.readBlob('0'.repeat(64)), withCode('BLOB_NOT_FOUND'));
  assert.equal(fs.existsSync(nested), false);
  const ref = content.putBlob('first-write');
  assert.equal(fs.existsSync(nested), true);
  assert.ok(fs.existsSync(content.blobPath(ref.digest)));
  const relative = new ContentFs({ dataRoot: 'engram-adv-relative-root' });
  assert.equal(relative.dataRoot, path.resolve('engram-adv-relative-root'));
  assert.equal(fs.existsSync(relative.dataRoot), false, 'constructing from a relative root must not create it');
});

test('contentFsPlugin resolves explicit roots without creating them, injects the service and leaves stored bytes readable after dispose', async (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-content-adv-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const dataRoot = path.join(sandbox, 'nested', 'data');
  assert.deepEqual(contentFsPlugin.normalizeConfig({ dataRoot }), { dataRoot: path.resolve(dataRoot) });
  assert.equal(fs.existsSync(dataRoot), false);
  for (const bad of [null, [], 'x', 42]) {
    assert.throws(() => contentFsPlugin.normalizeConfig(bad), withCode('CONTENT_INVALID_OPTIONS'));
  }
  const kernel = createKernel();
  try {
    const handle = kernel.plugin(contentFsPlugin, { dataRoot });
    await handle.whenReady();
    assert.equal(fs.existsSync(dataRoot), false, 'plugin registration must not create directories');
    const content = kernel.ctx.get(CONTENT_FS_SERVICE);
    assert.ok(content instanceof ContentFs);
    const ref = content.putBlob('via-plugin');
    assert.ok(fs.existsSync(content.blobPath(ref.digest)));
    let injected;
    const consumer = kernel.plugin({ name: 'adv-consumer', inject: [CONTENT_FS_SERVICE], apply(ctx) { injected = ctx[CONTENT_FS_SERVICE]; } });
    await consumer.whenReady();
    assert.equal(injected, content);
    await handle.dispose();
    assert.equal(kernel.ctx.get(CONTENT_FS_SERVICE), undefined);
    const reopened = new ContentFs({ dataRoot });
    assert.equal(reopened.readBlob(ref).toString(), 'via-plugin');
  } finally {
    await kernel.dispose();
  }
});
