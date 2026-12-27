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
import { SkillPackError, SkillContentStore, SKILL_PACK_SERVICE, SKILL_TYPE_ID, SKILL_SWITCHES, skillPackPlugin, registerSkillDefinition } from '../src/index.js';
import { SKILL_PACK_METHODS } from 'engram-contracts';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4-skill-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root }); await sqlite.whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  const writeGate = kernel.plugin(writeGatePlugin); await writeGate.whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  const skillHandle = kernel.plugin(skillPackPlugin); await skillHandle.whenReady();
  return { kernel, root, sqlite, writeGate, skillHandle, pack: kernel.ctx.get(SKILL_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'), schemas: kernel.ctx.get('schemaRegistry'), store: kernel.ctx.get('sqliteStore'), contentFs: kernel.ctx.get('contentFs'), content: new SkillContentStore({ dataRoot: root }) };
}
function err(code) { return (error) => error instanceof SkillPackError && error.code === code; }
const BASE = { name: 'Temp discipline', description: 'Close handles before deleting temp files', whenToUse: 'When running tests on Windows', tags: ['testing', 'windows'], userInvocable: true, body: 'Close handles, then remove temp directories.', scripts: [{ path: 'scripts/check.mjs', content: 'export const checked = true;\n' }] };
function fileAt(root, node, name = 'SKILL.md') { return path.join(root, 'content', 'skills', node.id, node.data.revHash, ...name.split('/')); }

test('skill pack registers type, nine switches, 15 frozen methods and idempotent definition', async (t) => {
  const { pack, schemas, switches } = await boot(t);
  for (const method of SKILL_PACK_METHODS) assert.equal(typeof pack[method], 'function', 'SkillPack.' + method);
  assert.equal(schemas.require(SKILL_TYPE_ID, 1).initialState, 'draft');
  assert.equal(SKILL_SWITCHES.length, 9);
  assert.equal(SKILL_SWITCHES.find((entry) => entry.id === 'skill.admission').default, false);
  for (const entry of SKILL_SWITCHES) assert.ok(switches.get(entry.id));
  assert.doesNotThrow(() => registerSkillDefinition(schemas, switches));
});

test('draft writes immutable SKILL.md plus script files and only metadata enters GAM', async (t) => {
  const { pack, root, graph } = await boot(t);
  const node = pack.draft(BASE);
  assert.equal(node.typeId, SKILL_TYPE_ID);
  assert.equal(node.state, 'draft');
  assert.equal(node.revision, 1);
  assert.equal(node.data.name, BASE.name);
  assert.equal(node.data.revHash.length, 64);
  assert.deepEqual(node.data.files.map((f) => f.path), ['SKILL.md', 'scripts/check.mjs']);
  assert.equal('body' in node.data, false);
  const md = pack.read({ nodeId: node.id });
  assert.equal(md.path, 'SKILL.md');
  assert.match(md.content, /^---\nname: "Temp discipline"\ndescription: "Close handles before deleting temp files"\nwhenToUse: "When running tests on Windows"\ntags: \["testing","windows"\]\nuser-invocable: true\n---\n/);
  assert.match(md.content, /Close handles, then remove temp directories\./);
  const script = pack.read({ nodeId: node.id, path: 'scripts/check.mjs' });
  assert.equal(script.content, 'export const checked = true;\n');
  assert.ok(fs.existsSync(fileAt(root, node)));
  assert.ok(fs.existsSync(fileAt(root, node, 'scripts/check.mjs')));
  assert.equal(pack.listFiles(node.id).length, 2);
  assert.equal(pack.list({ state: 'draft' }).length, 1);
  assert.equal(pack.list({ tag: 'testing' }).length, 1);
  assert.deepEqual(pack.list({ tag: 'missing' }), []);
  assert.equal(pack.list({ limit: 1 }).length, 1);
  assert.equal(graph.getNode(node.id).data.body, undefined);
});

test('draft rejects invalid metadata, unsafe script paths and duplicates without leaving files', async (t) => {
  const { pack, root } = await boot(t);
  assert.throws(() => pack.draft({ ...BASE, name: '' }), err('SKILL_INVALID'));
  assert.throws(() => pack.draft({ ...BASE, extra: true }), err('SKILL_INVALID'));
  assert.throws(() => pack.draft({ ...BASE, scripts: [{ path: 'scripts/../outside.js', content: 'x' }] }), err('SKILL_INVALID'));
  assert.throws(() => pack.draft({ ...BASE, scripts: [{ path: 'other/check.mjs', content: 'x' }] }), err('SKILL_INVALID'));
  assert.throws(() => pack.draft({ ...BASE, scripts: [{ path: 'scripts/a.js', content: 'a' }, { path: 'scripts/a.js', content: 'b' }] }), err('SKILL_INVALID'));
  assert.throws(() => pack.draft({ ...BASE, scripts: [{ path: 'scripts/A.js', content: 'a' }, { path: 'scripts/a.js', content: 'b' }] }), err('SKILL_INVALID'));
  assert.equal(fs.existsSync(path.join(root, 'content', 'skills')) ? fs.readdirSync(path.join(root, 'content', 'skills')).length : 0, 0);
});

test('activate requires explicit reviewer and records review; deprecate, retire, restore follow only allowed transitions', async (t) => {
  const { pack, governance, root } = await boot(t);
  let node = pack.draft(BASE);
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1 }), err('SKILL_REVIEW_REQUIRED'));
  assert.equal(pack.get(node.id).state, 'draft');
  node = pack.activate({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice' });
  assert.equal(node.state, 'active');
  const reviews = governance.listReviews({ nodeId: node.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].reviewer, 'alice');
  node = pack.deprecate({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'deprecated');
  node = pack.retire({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'retired');
  assert.ok(fs.existsSync(fileAt(root, node)), 'retired content stays for recycle restore');
  node = pack.restore({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'draft');
  assert.equal(node.data.revHash.length, 64);
  node = pack.activate({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'bob' });
  assert.equal(node.state, 'active');
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'bob' }), err('SKILL_STATE_INVALID'));
  // M7.2b2: draft-only reviseTags rewrites only data.tags (revHash/files/state unchanged, no review), rejects bad tags and non-draft states.
  const tagNode = pack.draft({ ...BASE, name: 'Tag rewrite', tags: ['old'] });
  const tagged = pack.reviseTags({ nodeId: tagNode.id, expectedRevision: 1, tags: ['new', 'needs-rewrite'] });
  assert.equal(tagged.state, 'draft'); assert.equal(tagged.revision, 2); assert.deepEqual(tagged.data.tags, ['new', 'needs-rewrite']); assert.equal(tagged.data.revHash, tagNode.data.revHash);
  assert.equal(governance.listReviews({ nodeId: tagNode.id }).length, 0);
  assert.throws(() => pack.reviseTags({ nodeId: tagNode.id, expectedRevision: 2, tags: [''] }), err('SKILL_INVALID'));
  assert.throws(() => pack.reviseTags({ nodeId: node.id, expectedRevision: node.revision, tags: ['x'] }), err('SKILL_STATE_INVALID'));
});

test('revise creates a new immutable revision, keeps old files, and edits active/deprecated back to draft', async (t) => {
  const { pack, content, root, graph } = await boot(t);
  let node = pack.draft(BASE);
  const first = node.data.revHash;
  node = pack.revise({ nodeId: node.id, expectedRevision: 1, ...BASE, body: 'New body for revision two.' });
  assert.equal(node.state, 'draft');
  assert.equal(node.revision, 2);
  assert.notEqual(node.data.revHash, first);
  assert.equal(pack.history(node.id).length, 2);
  assert.equal(pack.read({ nodeId: node.id }).content.includes('New body for revision two.'), true);
  assert.match(content.readFile(node.id, first, 'SKILL.md').toString(), /Close handles, then remove temp directories/);
  node = pack.activate({ nodeId: node.id, expectedRevision: 2, reviewer: 'alice' });
  assert.equal(node.state, 'active');
  const activeHash = node.data.revHash;
  node = pack.revise({ nodeId: node.id, expectedRevision: node.revision, ...BASE, body: 'Edit after activation.' });
  assert.equal(node.state, 'draft');
  assert.equal(node.revision, 5);
  assert.notEqual(node.data.revHash, activeHash);
  assert.equal(graph.listRevisions(node.id)[2].state, 'active');
  assert.equal(pack.get(node.id).state, 'draft');
  node = pack.activate({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'bob' });
  node = pack.deprecate({ nodeId: node.id, expectedRevision: node.revision });
  node = pack.revise({ nodeId: node.id, expectedRevision: node.revision, ...BASE, body: 'Edit deprecated.' });
  assert.equal(node.state, 'draft');
  node = pack.retire({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'retired');
  const before = pack.history(node.id).length;
  assert.throws(() => pack.revise({ nodeId: node.id, expectedRevision: node.revision, ...BASE, body: 'Too late.' }), err('SKILL_STATE_INVALID'));
  assert.equal(pack.history(node.id).length, before);
  assert.ok(fs.existsSync(fileAt(root, node)), 'content file still there after failed revise');
});

test('read verifies hashes, rejects manifest-external and corrupted content; activate also refuses corrupt content', async (t) => {
  const { pack, root, governance } = await boot(t);
  const node = pack.draft(BASE);
  assert.throws(() => pack.read({ nodeId: node.id, path: '../outside.txt' }), err('SKILL_FILE_NOT_FOUND'));
  assert.throws(() => pack.read({ nodeId: node.id, path: 'absent.txt' }), err('SKILL_FILE_NOT_FOUND'));
  fs.appendFileSync(fileAt(root, node), 'tampered');
  assert.throws(() => pack.read({ nodeId: node.id }), err('SKILL_CONTENT_CORRUPT'));
  // The static gate runs before #verifyAll: tampered content fails closed as SKILL_GATE_FAILED with zero review/revision.
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice' }), (error) => error.code === 'SKILL_GATE_FAILED' && Array.isArray(error.details.reasons) && error.details.reasons.includes('resources.size-mismatch'));
  assert.equal(pack.get(node.id).state, 'draft');
  assert.equal(pack.get(node.id).revision, 1);
  assert.equal(governance.listReviews({ nodeId: node.id }).length, 0);
});

test('feature switches block their write paths before mutation and pack off cascades', async (t) => {
  const { pack, switches, graph, governance } = await boot(t);
  switches.setEnabled('skill.draft', false);
  assert.throws(() => pack.draft(BASE), err('SKILL_FEATURE_DISABLED'));
  assert.equal(graph.listNodes({ typeId: SKILL_TYPE_ID }).length, 0);
  switches.setEnabled('skill.draft', true);
  const node = pack.draft(BASE);
  switches.setEnabled('skill.activate', false);
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice' }), err('SKILL_FEATURE_DISABLED'));
  assert.equal(governance.listReviews({ nodeId: node.id }).length, 0);
  switches.setEnabled('skill.activate', true);
  switches.setEnabled('skill.lifecycle', false);
  assert.throws(() => pack.retire({ nodeId: node.id, expectedRevision: 1 }), err('SKILL_FEATURE_DISABLED'));
  switches.setEnabled('skill.lifecycle', true);
  switches.setEnabled('skill.pack', false);
  assert.throws(() => pack.draft(BASE), err('SKILL_FEATURE_DISABLED'));
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice' }), err('SKILL_FEATURE_DISABLED'));
  assert.equal(graph.listNodes({ typeId: SKILL_TYPE_ID }).length, 1);
});

test('failed revise removes only its newly written content directory, and null-proto input is accepted', async (t) => {
  const { pack, root } = await boot(t);
  const node = pack.draft(Object.assign(Object.create(null), BASE));
  const before = fs.readdirSync(path.join(root, 'content', 'skills', node.id)).sort();
  assert.equal(before.length, 1);
  assert.throws(() => pack.revise({ nodeId: node.id, expectedRevision: 99, ...BASE, body: 'Will fail gate.' }), (e) => e.code === 'WRITE_REVISION_CONFLICT');
  assert.deepEqual(fs.readdirSync(path.join(root, 'content', 'skills', node.id)).sort(), before);
  assert.equal(pack.get(node.id).revision, 1);
});

test('list excludes other schema versions and get rejects wrong types/versions; lifecycle rejects unknown fields', async (t) => {
  const { pack, graph } = await boot(t);
  const node = pack.draft(BASE);
  assert.throws(() => pack.retire({ nodeId: node.id, expectedRevision: 1, bogus: true }), err('SKILL_INVALID'));
  assert.throws(() => pack.deprecate({ nodeId: node.id, expectedRevision: 1 }), err('SKILL_STATE_INVALID'));
  assert.throws(() => pack.restore({ nodeId: node.id, expectedRevision: 1 }), err('SKILL_STATE_INVALID'));
  const fake = graph.createNode({ typeId: 'other.type', schemaVersion: 1, state: 'x', data: {} });
  assert.throws(() => pack.get(fake.id), err('SKILL_WRONG_TYPE'));
  assert.throws(() => pack.get('missing'), err('SKILL_NODE_NOT_FOUND'));
});

test('revise to content already present in history reuses the existing revision directory instead of failing', async (t) => {
  const { pack, root } = await boot(t);
  let node = pack.draft(BASE);
  const firstHash = node.data.revHash;
  const firstRevision = node.revision;
  node = pack.revise({ nodeId: node.id, expectedRevision: firstRevision, ...BASE });
  assert.equal(node.data.revHash, firstHash);
  assert.equal(node.state, 'draft');
  assert.equal(node.revision, firstRevision + 1);
  assert.equal(fs.readdirSync(path.join(root, 'content', 'skills', node.id)).length, 1);
  node = pack.revise({ nodeId: node.id, expectedRevision: node.revision, ...BASE, body: 'Different body.' });
  const secondHash = node.data.revHash;
  assert.notEqual(secondHash, firstHash);
  node = pack.revise({ nodeId: node.id, expectedRevision: node.revision, ...BASE });
  assert.equal(node.data.revHash, firstHash);
  assert.equal(fs.readdirSync(path.join(root, 'content', 'skills', node.id)).length, 2);
  assert.equal(pack.history(node.id).length, 4);
});

import { scanExternalSkills, parseExternalSkill, classifyExternalSkills, externalSkillAlias } from '../src/index.js';

test('external skill scanner indexes directory/flat sources read-only and diagnoses invalid entries', async () => {
  const os = await import('node:os'); const fsx = fs;
  const root = fsx.mkdtempSync(path.join(os.tmpdir(), 'engram-ext-skill-'));
  try {
    fsx.mkdirSync(path.join(root, 'good'));
    fsx.writeFileSync(path.join(root, 'good', 'SKILL.md'), '---\nname: "Good Skill"\ndescription: "Does good"\nwhenToUse: "When good"\ntags: ["a"]\nuser-invocable: false\n---\nBODY\n');
    fsx.writeFileSync(path.join(root, 'flat.md'), '---\nname: Flat\ndescription: Flat body\ndisable-model-invocation: true\n---\nflat');
    fsx.mkdirSync(path.join(root, 'suite', 'nested'), { recursive: true });
    fsx.writeFileSync(path.join(root, 'suite', 'nested', 'SKILL.md'), '---\nname: Nested\ndescription: Nested body\n---\nnested');
    fsx.writeFileSync(path.join(root, 'bad.md'), '---\nname: Bad\n---\nno description');
    fsx.writeFileSync(path.join(root, 'badurl.md'), '---\nname: "x"\ndescription: "y"\nuser-invocable: maybe\n---\n');
    const result = scanExternalSkills({ roots: [root, path.join(root, 'missing-root')] });
    assert.equal(result.indexedCount, 3); assert.equal(result.invalidCount, 2); assert.equal(result.entries.length, 5);
    const nested = result.entries.find((e) => e.displayPath === 'suite/nested'); assert.ok(nested); assert.equal(nested.kind, 'directory'); assert.equal(nested.name, 'Nested'); assert.equal(nested.status, 'indexed');
    const good = result.entries.find((e) => e.displayPath === 'good'); assert.equal(good.status, 'indexed'); assert.equal(good.name, 'Good Skill'); assert.equal(good.kind, 'directory'); assert.equal(good.userInvocable, false); assert.equal('body' in good, false); assert.equal(parseExternalSkill(fs.readFileSync(path.join(root,'good','SKILL.md'),'utf8')).body.includes('BODY'), true); assert.equal(/^[0-9a-f]{64}$/.test(good.digest), true);
    const flat = result.entries.find((e) => e.displayPath === 'flat.md'); assert.equal(flat.disableModelInvocation, true);
    assert.equal(result.entries.find((e) => e.displayPath === 'bad.md').error.code, 'SKILL_FIELD_REQUIRED');
    assert.equal(result.entries.find((e) => e.displayPath === 'badurl.md').error.code, 'SKILL_FIELD_INVALID');
    assert.ok(result.diagnostics.some((d) => d.code === 'ROOT_UNAVAILABLE'));
    assert.equal(parseExternalSkill('---\nname: NoDesc\n---\n').ok, false);
  } finally { fsx.rmSync(root, { recursive: true, force: true }); }
});

test('external classification applies disabled overlay, digest change and missing diagnostics', () => {
  const result = { entries: [
    { id: '0:good', status: 'indexed', digest: 'new', name: 'Good Skill', rootIndex: 0, kind: 'directory', displayPath: 'good' },
    { id: '0:flat', status: 'indexed', digest: 'flat', name: 'Flat', rootIndex: 0, kind: 'flat', displayPath: 'flat.md' },
    { id: '0:bad', status: 'invalid', displayPath: 'bad' },
  ], diagnostics: [] };
  const state = classifyExternalSkills(result, { disabledSkills: [externalSkillAlias('Good Skill', '0:good')], previousDigests: { '0:flat': 'old', '0:gone': 'x' } });
  assert.equal(state.entries.find((e) => e.id === '0:good').status, 'disabled'); assert.equal(state.entries.find((e) => e.id === '0:flat').status, 'changed'); assert.equal(state.entries.find((e) => e.id === '0:bad').status, 'invalid');
  assert.equal(state.indexedCount, 2); assert.equal(state.activeCount, 0); assert.equal(state.disabledCount, 1); assert.equal(state.changedCount, 1); assert.equal(state.invalidCount, 1); assert.equal(state.missingCount, 1); assert.deepEqual([...state.missingIds], ['0:gone']);
  assert.equal(state.entries.find((e) => e.id === '0:flat').alias, 'flat-0flat');
});

test('external classification marks later same-name entries shadowed by earlier root', () => {
  const entries=[{id:'0:a',status:'indexed',digest:'d1',name:'Same',rootIndex:0},{id:'1:b',status:'indexed',digest:'d2',name:'Same',rootIndex:1},{id:'0:c',status:'indexed',digest:'d3',name:'unique',rootIndex:0}];
  const s=classifyExternalSkills({entries,diagnostics:[]},{}); const a=s.entries.find(e=>e.id==='0:a'); const b=s.entries.find(e=>e.id==='1:b'); assert.equal(a.status,'active'); assert.equal(b.status,'shadowed'); assert.equal(b.effective,false); assert.equal(b.shadowedBy,'0:a'); assert.equal(s.shadowedCount,1); assert.equal(s.activeCount,2);
});
