import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { SkillPackError, SKILL_PACK_SERVICE, SKILL_TYPE_ID, SKILL_SCHEMA_VERSION, skillPackPlugin, SkillContentStore, buildManifest, revHashOf, skillFileRole, SKILL_TEXT_MAX_BYTES } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k8c17-files-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  return { root, pack: kernel.ctx.get(SKILL_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'), gate: kernel.ctx.get('writeGate') };
}
function err(code) { return (error) => error instanceof SkillPackError && error.code === code; }
function snapshot(b) { return JSON.stringify({ nodes: b.graph.listNodes({}).map((n) => [n.id, n.data.revHash, n.revision, n.data.files.length]), outbox: b.graph.listOutbox({}).length }); }
const BASE = { name: 'Read only viewer', description: 'Reads scripts as text only', body: 'Body with literal <script> marker.\n', tags: ['viewer'], scripts: [{ path: 'scripts/check.mjs', content: 'console.log("<script>alert(1)</script>"); // do not execute\n' }, { path: 'scripts/notes.txt', content: 'plain notes\n' }] };

test('skillFileRole classifies document, script, reference and other without touching files', () => {
  assert.equal(skillFileRole('SKILL.md'), 'document'); assert.equal(skillFileRole('scripts/a.mjs'), 'script'); assert.equal(skillFileRole('references/guide.md'), 'reference'); assert.equal(skillFileRole('other/data.txt'), 'other');
});

test('readText returns bounded read-only text with manifest hash, size and role for SKILL.md and scripts', async (t) => {
  const b = await boot(t);
  const node = b.pack.draft(BASE); const before = snapshot(b);
  const doc = b.pack.readText({ nodeId: node.id, path: 'SKILL.md' });
  assert.equal(doc.path, 'SKILL.md'); assert.equal(doc.role, 'document'); assert.equal(doc.encoding, 'utf-8'); assert.equal(doc.revHash, node.data.revHash); assert.equal(doc.size, Buffer.byteLength(doc.content)); assert.equal(doc.sha256, createHash('sha256').update(Buffer.from(doc.content)).digest('hex')); assert.match(doc.content, /^---\nname: "Read only viewer"/); assert.equal(doc.content, b.pack.read({ nodeId: node.id }).content);
  const script = b.pack.readText({ nodeId: node.id, path: 'scripts/check.mjs' });
  assert.equal(script.role, 'script'); assert.equal(script.encoding, 'utf-8'); assert.equal(script.content, BASE.scripts[0].content); assert.equal(script.size, Buffer.byteLength(script.content)); assert.equal(script.sha256, createHash('sha256').update(Buffer.from(script.content)).digest('hex'));
  assert.match(script.content, /<script>alert\(1\)<\/script>/, 'script text is returned verbatim as data, never executed or sanitized into something else');
  assert.ok(b.pack.readText({ nodeId: node.id, path: 'scripts/notes.txt' }).content.includes('plain notes'));
  assert.equal(JSON.stringify(doc).includes('content-type'), false);
  assert.equal(snapshot(b), before, 'readText is strictly read-only');
});

test('readText rejects non-manifest, traversal, absolute and unsafe paths without leaking content', async (t) => {
  const b = await boot(t);
  const node = b.pack.draft(BASE); const before = snapshot(b);
  const extra = path.join(b.root, 'content', 'skills', node.id, node.data.revHash, 'scripts', 'not-in-manifest.txt'); fs.writeFileSync(extra, 'SECRET_NOT_IN_MANIFEST');
  for (const bad of ['../secret.txt', 'scripts/../SKILL.md', 'scripts/../../x', '/etc/passwd', 'C:/Windows/win.ini', 'C:\\temp\\x.txt', 'scripts\\check.mjs', 'scripts//check.mjs', 'scripts/./check.mjs', 'scripts/a\u0000b.txt', '']) {
    let error; try { b.pack.readText({ nodeId: node.id, path: bad }); } catch (caught) { error = caught; }
    assert.ok(error instanceof SkillPackError && error.code === 'SKILL_INVALID', 'unsafe path rejected: ' + JSON.stringify(bad)); assert.equal(JSON.stringify(error.details ?? {}).includes('SECRET'), false);
  }
  assert.throws(() => b.pack.readText({ nodeId: node.id, path: 'scripts/not-in-manifest.txt' }), err('SKILL_FILE_NOT_FOUND'), 'existing content file outside the manifest is never readable');
  assert.throws(() => b.pack.readText({ nodeId: node.id, path: 'scripts/missing.mjs' }), err('SKILL_FILE_NOT_FOUND'));
  assert.equal(snapshot(b), before);
});

test('readText refuses files over 256 KiB, NUL/binary content and corrupted bytes with stable codes', async (t) => {
  const b = await boot(t);
  const bigBytes = 'a'.repeat(SKILL_TEXT_MAX_BYTES + 1);
  const big = b.pack.draft({ name: 'Big text', description: 'Too large to preview', body: 'Body', scripts: [{ path: 'scripts/big.txt', content: bigBytes }] });
  let error; try { b.pack.readText({ nodeId: big.id, path: 'scripts/big.txt' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof SkillPackError && error.code === 'SKILL_FILE_TOO_LARGE'); assert.equal(error.details.path, 'scripts/big.txt'); assert.equal(error.details.role, 'script'); assert.equal(error.details.size, Buffer.byteLength(bigBytes)); assert.equal('content' in error.details, false, 'too-large response leaks no truncated content');
  const nul = b.pack.draft({ name: 'Nul text', description: 'Has NUL', body: 'Body', scripts: [{ path: 'scripts/nul.txt', content: 'abc\u0000def' }] });
  error = null; try { b.pack.readText({ nodeId: nul.id, path: 'scripts/nul.txt' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof SkillPackError && error.code === 'SKILL_FILE_NOT_TEXT'); assert.equal('content' in error.details, false); assert.equal(error.details.size, 7);
  const corrupt = b.pack.draft({ name: 'Corrupt text', description: 'Will be corrupted', body: 'Body', scripts: [{ path: 'scripts/a.txt', content: 'original\n' }] });
  const target = path.join(b.root, 'content', 'skills', corrupt.id, corrupt.data.revHash, 'scripts', 'a.txt');
  fs.writeFileSync(target, 'tampered\n'); error = null; try { b.pack.readText({ nodeId: corrupt.id, path: 'scripts/a.txt' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof SkillPackError && error.code === 'SKILL_CONTENT_CORRUPT'); assert.equal('content' in error.details, false);
  fs.rmSync(target); error = null; try { b.pack.readText({ nodeId: corrupt.id, path: 'scripts/a.txt' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof SkillPackError && error.code === 'SKILL_FILE_NOT_FOUND'); assert.equal('content' in error.details, false);
});

test('readText reports invalid UTF-8 manifest content as SKILL_FILE_NOT_TEXT without returning replacement characters', async (t) => {
  const b = await boot(t);
  const id = randomUUID(); const store = new SkillContentStore({ dataRoot: b.root });
  const badBytes = Buffer.from([0xff, 0xfe, 0x80, 0x41]); const md = '---\nname: "Binary script"\ndescription: "Not UTF-8"\n---\nBody\n';
  const entries = [{ path: 'SKILL.md', bytes: Buffer.from(md, 'utf8') }, { path: 'scripts/raw.bin', bytes: badBytes }];
  const manifest = buildManifest(entries); const revHash = revHashOf(manifest); store.writeVersion({ skillId: id, revHash, files: entries });
  b.gate.submit({ kind: 'node.create', id, typeId: SKILL_TYPE_ID, schemaVersion: SKILL_SCHEMA_VERSION, data: { name: 'Binary script', description: 'Not UTF-8', revHash, files: manifest }, actor: 'file-tests', reason: null });
  let error; try { b.pack.readText({ nodeId: id, path: 'scripts/raw.bin' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof SkillPackError && error.code === 'SKILL_FILE_NOT_TEXT'); assert.equal(error.details.size, badBytes.length); assert.equal(error.details.sha256, createHash('sha256').update(badBytes).digest('hex')); assert.equal('content' in error.details, false);
  assert.equal(b.pack.readText({ nodeId: id, path: 'SKILL.md' }).role, 'document');
  assert.throws(() => b.pack.readText({ nodeId: id, path: 'SKILL.md', maxBytes: 0 }), err('SKILL_INVALID')); assert.throws(() => b.pack.readText({ nodeId: id, path: 'SKILL.md', maxBytes: SKILL_TEXT_MAX_BYTES + 1 }), err('SKILL_INVALID'));
});

test('readText accepts a file exactly at 256 KiB and returns the whole text, while 256 KiB + 1 stays rejected', async (t) => {
  const b = await boot(t);
  const exact = 'a'.repeat(SKILL_TEXT_MAX_BYTES);
  const node = b.pack.draft({ name: 'Exact preview limit', description: 'Boundary test', body: 'Body', scripts: [{ path: 'scripts/exact.txt', content: exact }] });
  const result = b.pack.readText({ nodeId: node.id, path: 'scripts/exact.txt' });
  assert.equal(result.size, SKILL_TEXT_MAX_BYTES); assert.equal(result.content.length, SKILL_TEXT_MAX_BYTES); assert.equal(result.content, exact); assert.equal(result.role, 'script');
  assert.equal(result.sha256, createHash('sha256').update(Buffer.from(exact)).digest('hex'));
});

test('readText rejects a symlinked file, a scripts directory junction to another revision, and a revision directory junction inside the same content root', async (t) => {
  const b = await boot(t); const script = 'console.log("junction script");\n';
  const a = b.pack.draft({ name: 'Junction A', description: 'A', body: 'Body A', scripts: [{ path: 'scripts/check.mjs', content: script }] });
  const other = b.pack.draft({ name: 'Junction B', description: 'B', body: 'Body B', scripts: [{ path: 'scripts/check.mjs', content: script }] });
  const dirA = path.join(b.root, 'content', 'skills', a.id, a.data.revHash); const dirB = path.join(b.root, 'content', 'skills', other.id, other.data.revHash);
  const scriptsA = path.join(dirA, 'scripts'); const targetA = path.join(scriptsA, 'check.mjs'); const targetB = path.join(dirB, 'scripts', 'check.mjs');
  let fileLinked = false; const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.rmSync(targetA);
  try { fs.symlinkSync(targetB, targetA, 'file'); fileLinked = true; } catch (error) { if (!['EPERM', 'EACCES', 'UNKNOWN'].includes(error && error.code)) throw error; }
  if (fileLinked) assert.throws(() => b.pack.readText({ nodeId: a.id, path: 'scripts/check.mjs' }), err('SKILL_CONTENT_CORRUPT'), 'a file symlink pointing at another revision is rejected');
  else {
    // Windows without symlink privilege: a directory junction at the file path still exercises the lstat symlink rejection branch.
    const planted = path.join(b.root, 'planted-dir'); fs.mkdirSync(planted, { recursive: true }); fs.symlinkSync(planted, targetA, linkType);
    assert.throws(() => b.pack.readText({ nodeId: a.id, path: 'scripts/check.mjs' }), err('SKILL_CONTENT_CORRUPT'), 'a junction at the file path is not a regular file');
    fs.rmSync(targetA, { recursive: true, force: true });
  }
  fs.rmSync(targetA, { force: true }); fs.writeFileSync(targetA, script);
  fs.rmSync(scriptsA, { recursive: true, force: true });
  fs.symlinkSync(path.join(dirB, 'scripts'), scriptsA, linkType);
  assert.throws(() => b.pack.readText({ nodeId: a.id, path: 'scripts/check.mjs' }), err('SKILL_CONTENT_CORRUPT'), 'a scripts directory junction to another revision is rejected even though it stays under content/skills');
  const c = b.pack.draft({ name: 'Junction C', description: 'C', body: 'Body C', scripts: [{ path: 'scripts/check.mjs', content: script }] });
  const dirC = path.join(b.root, 'content', 'skills', c.id, c.data.revHash);
  fs.rmSync(dirC, { recursive: true, force: true }); fs.symlinkSync(dirB, dirC, linkType);
  assert.throws(() => b.pack.readText({ nodeId: c.id, path: 'scripts/check.mjs' }), err('SKILL_CONTENT_CORRUPT'), 'a revision directory junction to another version is rejected by the exact version-directory realpath check');
  assert.equal(b.pack.readText({ nodeId: other.id, path: 'scripts/check.mjs' }).content, script, 'the real target revision stays readable');
});

test('TOCTOU: a stale smaller fstat size during the read is detected as corrupt and never returns truncated content', async (t) => {
  const b = await boot(t); const content = 'console.log("toctou guard");\n'.repeat(4);
  const node = b.pack.draft({ name: 'TOCTOU guard', description: 'Detect growth during read', body: 'Body', scripts: [{ path: 'scripts/race.mjs', content }] });
  const originalFstat = fs.fstatSync; let calls = 0;
  fs.fstatSync = function patchedFstat(fd, options) {
    const real = originalFstat.call(fs, fd, options); calls += 1; const size = real.size;
    return new Proxy(real, { get(target, prop) { if (prop === 'size') return size - 10; const value = Reflect.get(target, prop, target); return typeof value === 'function' ? value.bind(target) : value; } });
  };
  let error = null;
  try { try { b.pack.readText({ nodeId: node.id, path: 'scripts/race.mjs' }); } catch (caught) { error = caught; } }
  finally { fs.fstatSync = originalFstat; }
  assert.ok(calls >= 1, 'fstat was used for the bounded read'); assert.ok(error instanceof SkillPackError && error.code === 'SKILL_CONTENT_CORRUPT', 'a size that changes/stales during read is rejected'); assert.equal('content' in (error.details || {}), false);
  assert.equal(b.pack.readText({ nodeId: node.id, path: 'scripts/race.mjs' }).content, content, 'after restoring fs the exact content reads normally');
});
