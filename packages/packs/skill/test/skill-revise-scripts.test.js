import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { SkillPackError, SKILL_PACK_SERVICE, skillPackPlugin } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k8c17-revise-'));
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
  return { root, pack: kernel.ctx.get(SKILL_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'), store: kernel.ctx.get('sqliteStore') };
}
function err(code) { return (error) => error instanceof SkillPackError && error.code === code; }
const SCRIPTS = [{ path: 'scripts/check.mjs', content: 'export const checked = true;\n' }, { path: 'scripts/lib/helper.js', content: 'export const helper = 1;\n' }];
const BASE = { name: 'Script keeper', description: 'Keeps scripts across body edits', whenToUse: 'When revising', tags: ['scripts', 'keep'], userInvocable: true, body: 'Original body text.\n', scripts: SCRIPTS };
function fields(node) { const d = node.data; return { nodeId: node.id, expectedRevision: node.revision, name: d.name, description: d.description, whenToUse: d.whenToUse, tags: [...d.tags], userInvocable: d.userInvocable, disableModelInvocation: d.disableModelInvocation }; }
function scriptFiles(node) { return node.data.files.filter((f) => f.path !== 'SKILL.md').map((f) => ({ path: f.path, sha256: f.sha256, size: f.size })); }
function versionDirs(root, id) { return fs.readdirSync(path.join(root, 'content', 'skills', id)).sort(); }

for (const state of ['draft', 'active', 'deprecated']) {
  test('omitting scripts on revise preserves every script byte and the old revision for a ' + state + ' skill', async (t) => {
    const { pack, root, graph } = await boot(t);
    let node = pack.draft(BASE);
    if (state === 'active' || state === 'deprecated') node = pack.activate({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'revise-tests' });
    if (state === 'deprecated') node = pack.deprecate({ nodeId: node.id, expectedRevision: node.revision });
    const before = pack.get(node.id); const oldScripts = scriptFiles(before); const oldRevision = before.revision; const oldHash = before.data.revHash;
    const oldContents = Object.fromEntries(oldScripts.map((file) => [file.path, pack.read({ nodeId: node.id, path: file.path }).content]));
    const revised = pack.revise({ ...fields(before), body: 'Body changed without touching scripts.\n' });
    assert.equal(revised.state, 'draft'); assert.equal(revised.revision, oldRevision + (state === 'draft' ? 1 : 2), 'revise creates a data revision and active/deprecated also transition back to draft'); assert.notEqual(revised.data.revHash, oldHash);
    assert.deepEqual(scriptFiles(revised), oldScripts, 'path, sha256 and size of every script stay identical');
    for (const file of oldScripts) assert.equal(pack.read({ nodeId: node.id, path: file.path }).content, oldContents[file.path]);
    assert.match(pack.read({ nodeId: node.id }).content, /Body changed without touching scripts/);
    assert.ok(versionDirs(root, node.id).includes(oldHash), 'old revision content directory stays intact');
    assert.ok(versionDirs(root, node.id).includes(revised.data.revHash), 'new revision content directory exists');
    const oldRevisionView = graph.listRevisions(node.id).find((rev) => rev.revision === oldRevision);
    assert.equal(oldRevisionView.data.revHash, oldHash, 'old revision record keeps its original hash');
    assert.equal(pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }).content, oldContents['scripts/check.mjs']);
  });
}

test('scripts:[] explicitly clears scripts while an explicit array replaces the complete set', async (t) => {
  const { pack, root } = await boot(t);
  let node = pack.draft(BASE);
  const oldHash = node.data.revHash; const oldScript = pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }).content;
  const cleared = pack.revise({ ...fields(node), scripts: [], body: 'Now without scripts.\n' });
  assert.deepEqual(cleared.data.files.map((f) => f.path), ['SKILL.md']);
  assert.equal(cleared.state, 'draft');
  assert.throws(() => pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }), err('SKILL_FILE_NOT_FOUND'), 'new revision no longer exposes the script');
  assert.equal(pack.listFiles(node.id).some((f) => f.path === 'scripts/check.mjs'), false);
  assert.equal(fs.readFileSync(path.join(root, 'content', 'skills', node.id, oldHash, 'scripts', 'check.mjs'), 'utf8'), oldScript, 'old revision script bytes are never deleted or rewritten');
  const replaced = pack.revise({ ...fields(cleared), scripts: [{ path: 'scripts/check.mjs', content: 'export const checked = false;\n' }, { path: 'scripts/new.mjs', content: 'export const added = true;\n' }], body: 'With replaced scripts.\n' });
  assert.deepEqual(replaced.data.files.map((f) => f.path), ['SKILL.md', 'scripts/check.mjs', 'scripts/new.mjs']);
  assert.equal(pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }).content, 'export const checked = false;\n');
  assert.equal(pack.read({ nodeId: node.id, path: 'scripts/new.mjs' }).content, 'export const added = true;\n');
  assert.notEqual(pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }).content, oldScript);
  const old = pack.history(node.id).find((entry) => entry.revision === node.revision); assert.equal(old.revHash, oldHash);
});

test('invalid scripts on revise leave no new node revision or content directory, and corrupt preserved scripts block the revise', async (t) => {
  const { pack, root, graph } = await boot(t);
  const node = pack.draft(BASE);
  const before = pack.get(node.id); const revisionsBefore = graph.listRevisions(node.id).length; const dirsBefore = versionDirs(root, node.id);
  assert.throws(() => pack.revise({ ...fields(before), scripts: [{ path: 'scripts/../escape.mjs', content: 'x' }], body: 'Bad script path.\n' }), err('SKILL_INVALID'));
  assert.equal(pack.get(node.id).revision, before.revision); assert.equal(graph.listRevisions(node.id).length, revisionsBefore); assert.deepEqual(versionDirs(root, node.id), dirsBefore);
  assert.throws(() => pack.revise({ ...fields(before), scripts: [{ path: 'other/not-allowed.mjs', content: 'x' }], body: 'Bad prefix.\n' }), err('SKILL_INVALID'));
  assert.equal(pack.get(node.id).revision, before.revision);

  const scriptPath = path.join(root, 'content', 'skills', node.id, before.data.revHash, 'scripts', 'check.mjs');
  fs.writeFileSync(scriptPath, 'tampered bytes');
  assert.throws(() => pack.revise({ ...fields(before), body: 'Should not be allowed to lose scripts.\n' }), err('SKILL_CONTENT_CORRUPT'));
  assert.equal(pack.get(node.id).revision, before.revision); assert.equal(graph.listRevisions(node.id).length, revisionsBefore); assert.deepEqual(versionDirs(root, node.id), dirsBefore);
});

test('draft omission still starts with SKILL.md only', async (t) => {
  const { pack } = await boot(t);
  const { scripts, ...withoutScripts } = BASE;
  const node = pack.draft(withoutScripts);
  assert.deepEqual(node.data.files.map((f) => f.path), ['SKILL.md']);
});

test('a revise whose writeGate submit fails after writing cleans the new revision directory but preserves the old scripts byte-for-byte', async (t) => {
  const { pack, root, graph } = await boot(t);
  const node = pack.draft(BASE); const before = pack.get(node.id); const beforeDirs = versionDirs(root, node.id); const oldRevisions = graph.listRevisions(node.id).length; const oldScript = pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }).content;
  assert.throws(() => pack.revise({ ...fields(before), body: 'This revision will fail at the gate.\n', actor: 42 }), (error) => error && error.code === 'WRITE_COMMAND_INVALID');
  assert.deepEqual(versionDirs(root, node.id), beforeDirs, 'failed revise removes the newly written revision directory');
  assert.equal(graph.listRevisions(node.id).length, oldRevisions); assert.equal(pack.get(node.id).revision, before.revision);
  assert.deepEqual(scriptFiles(pack.get(node.id)), scriptFiles(before)); assert.equal(pack.read({ nodeId: node.id, path: 'scripts/check.mjs' }).content, oldScript);
  for (const script of SCRIPTS) assert.equal(pack.read({ nodeId: node.id, path: script.path }).content, script.content, 'old script bytes stay readable after the failed gate submit');
});
