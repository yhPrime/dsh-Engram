import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { readExternalState, writeExternalState, externalStateFor, executeExternalSkillCommand } from '../external-skill-manager.js';
const TMP = 'C:\\Users\\yh\\AppData\\Local\\Temp';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(TMP, 'engram-ext-life-'));
  const extRoot = path.join(root, 'external'); const sf = path.join(root, 'external-skill-state.json');
  fs.mkdirSync(path.join(extRoot, 'skill-a'), { recursive: true });
  const file = path.join(extRoot, 'skill-a', 'SKILL.md');
  fs.writeFileSync(file, '---\nname: External Life\ndescription: Lifecycle fixture\nwhenToUse: when lifecycle is tested\ntags: ["ext"]\n---\n# External Life\n\nRead the fixture carefully.\n');
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
  return { root, extRoot, sf, file, external: { roots: [extRoot], stateFile: sf, disabledSkills: [], maxDepth: 4 } };
}
test('external overlays persist ignore/restore and disable/enable across manager calls', (t) => {
  const f = fixture(t);
  let s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'active'); assert.equal(s.activeCount, 1); assert.equal(s.ignoredCount, 0);
  const id = s.entries[0].id;
  let out = executeExternalSkillCommand({ external: f.external, action: 'external.ignore', input: { id } });
  assert.equal(out.changed, true); assert.equal(out.state.entries[0].status, 'ignored'); assert.equal(out.state.activeCount, 0); assert.equal(out.state.indexedCount, 0);
  s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'ignored'); assert.equal(s.ignoredCount, 1); assert.deepEqual(readExternalState(f.sf).ignored, [id]);
  out = executeExternalSkillCommand({ external: f.external, action: 'external.restore', input: { id } }); assert.equal(out.state.entries[0].status, 'active');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.disable', input: { id } }); assert.equal(out.state.entries[0].status, 'disabled'); assert.equal(out.state.disabledCount, 1);
  s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'disabled');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.enable', input: { id } }); assert.equal(out.state.entries[0].status, 'active');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.ignore', input: { id } }); assert.equal(out.state.entries[0].status, 'ignored');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.restore', input: { id } }); assert.equal(out.state.entries[0].status, 'active');
  f.external.disabledSkills = ['External Life']; s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'disabled');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.enable', input: { id } }); assert.equal(out.state.entries[0].status, 'disabled');
});
test('acceptChanges updates the digest baseline without clearing overlays', (t) => {
  const f = fixture(t); let s = externalStateFor(f.external); const id = s.entries[0].id;
  executeExternalSkillCommand({ external: f.external, action: 'external.disable', input: { id } });
  fs.writeFileSync(f.file, fs.readFileSync(f.file, 'utf8') + '\nchanged body\n');
  s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'disabled');
  executeExternalSkillCommand({ external: f.external, action: 'external.enable', input: { id } });
  s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'changed');
  const out = executeExternalSkillCommand({ external: f.external, action: 'external.acceptChanges', input: {} });
  assert.equal(out.state.entries[0].status, 'active'); assert.equal(out.state.activeCount, 1);
});
test('external.fork creates a self-managed skill draft from active external content without touching source', async (t) => {
  const f = fixture(t); const before = fs.readFileSync(f.file);
  const rt = await createEngramRuntime({ dataRoot: path.join(f.root, 'data') });
  try {
    const s = externalStateFor(f.external); const id = s.entries[0].id;
    const out = executeExternalSkillCommand({ external: f.external, runtime: rt, action: 'external.fork', input: { id } });
    assert.equal(out.node.state, 'draft'); assert.equal(out.sourceId, id);
    const drafts = rt.services.skillPack.list({ state: 'draft' }); assert.equal(drafts.length, 1); assert.equal(drafts[0].data.name, 'External Life');
    const read = rt.services.skillPack.read({ nodeId: drafts[0].id, path: 'SKILL.md' }); assert.ok(read.content.includes('# External Life')); assert.ok(read.content.includes('Read the fixture carefully.'));
    assert.ok(fs.readFileSync(f.file).equals(before), 'fork must not write the external source');
  } finally { await rt.dispose(); }
});
test('invalid external command inputs fail with stable errors and no state change', (t) => {
  const f = fixture(t); const id = externalStateFor(f.external).entries[0].id;
  assert.throws(() => executeExternalSkillCommand({ external: f.external, action: 'external.ignore', input: { id, extra: true } }), (e) => e.code === 'EXTERNAL_SKILL_INVALID');
  assert.throws(() => executeExternalSkillCommand({ external: f.external, action: 'external.ignore', input: { id: 'missing' } }), (e) => e.code === 'EXTERNAL_SKILL_NOT_FOUND');
  assert.equal(externalStateFor(f.external).entries[0].status, 'active');
});
