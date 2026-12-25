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
  assert.deepEqual(out.state.entries[0].disabledBy, ['overlay']);
  s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'disabled');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.enable', input: { id } }); assert.equal(out.state.entries[0].status, 'active');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.ignore', input: { id } }); assert.equal(out.state.entries[0].status, 'ignored');
  out = executeExternalSkillCommand({ external: f.external, action: 'external.restore', input: { id } }); assert.equal(out.state.entries[0].status, 'active');
  f.external.disabledSkills = ['External Life']; s = externalStateFor(f.external); assert.equal(s.entries[0].status, 'disabled');
  assert.deepEqual(s.entries[0].disabledBy, ['config']);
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
    const forkHistory = rt.services.skillPack.history(out.node.id); assert.equal(forkHistory[0].actor, 'external-fork'); assert.equal(forkHistory[0].reason, 'fork:' + id);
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
test('external.prefer persists a shadowed winner, rewires shadows and never bypasses tightened states', (t) => {
  const root=fs.mkdtempSync(path.join(TMP,'engram-ext-prefer-')); t.after(()=>{ try{fs.rmSync(root,{recursive:true,force:true});}catch{} });
  const roots=[path.join(root,'one'),path.join(root,'two'),path.join(root,'three')];
  roots.forEach((dir,i)=>{ const d=path.join(dir,'skill-'+i); fs.mkdirSync(d,{recursive:true}); fs.writeFileSync(path.join(d,'SKILL.md'),'---\nname: Same External\ndescription: duplicate '+(i+1)+'\n---\nBODY-'+i+'\n'); });
  const external={roots,stateFile:path.join(root,'state.json'),disabledSkills:[],maxDepth:4};
  let s=externalStateFor(external); assert.equal(s.entries.length,3); let first=s.entries[0], second=s.entries[1], third=s.entries[2];
  assert.equal(first.status,'active'); assert.equal(second.status,'shadowed'); assert.equal(third.status,'shadowed'); assert.equal(second.shadowedBy,first.id); assert.equal(third.shadowedBy,first.id);
  let out=executeExternalSkillCommand({external,action:'external.prefer',input:{id:second.id}});
  assert.equal(out.changed,true); const chosen=out.state.entries.find(e=>e.id===second.id); assert.equal(chosen.status,'active'); assert.equal(chosen.effective,true); assert.equal(chosen.shadowedBy,undefined);
  assert.equal(out.state.entries.find(e=>e.id===first.id).status,'shadowed'); assert.equal(out.state.entries.find(e=>e.id===first.id).shadowedBy,second.id); assert.equal(out.state.entries.find(e=>e.id===third.id).shadowedBy,second.id);
  assert.deepEqual(readExternalState(external.stateFile).preferred,[second.id]); assert.deepEqual(externalStateFor(external).entries.map(e=>e.status),['shadowed','active','shadowed']);
  out=executeExternalSkillCommand({external,action:'external.prefer',input:{id:second.id}}); assert.equal(out.changed,false); assert.equal(out.state.entries.find(e=>e.id===second.id).status,'active');
  out=executeExternalSkillCommand({external,action:'external.prefer',input:{id:third.id}}); assert.equal(out.changed,true); assert.equal(out.state.entries.find(e=>e.id===third.id).status,'active'); assert.equal(out.state.entries.find(e=>e.id===first.id).shadowedBy,third.id); assert.equal(out.state.entries.find(e=>e.id===second.id).shadowedBy,third.id); assert.deepEqual(readExternalState(external.stateFile).preferred,[third.id]);
  fs.appendFileSync(path.join(roots[1],'skill-1','SKILL.md'),'changed\n'); s=externalStateFor(external); assert.equal(s.entries.find(e=>e.id===second.id).status,'changed'); assert.equal(s.entries.find(e=>e.id===third.id).status,'active');
  assert.throws(()=>executeExternalSkillCommand({external,action:'external.prefer',input:{id:second.id}}),e=>e.code==='EXTERNAL_SKILL_NOT_ACTIVE');
  out=executeExternalSkillCommand({external,action:'external.acceptChanges',input:{}}); assert.equal(out.state.entries.find(e=>e.id===third.id).status,'active'); assert.equal(out.state.entries.find(e=>e.id===second.id).status,'shadowed'); assert.deepEqual(readExternalState(external.stateFile).preferred,[third.id]);
  assert.throws(()=>executeExternalSkillCommand({external,action:'external.prefer',input:{id:first.id,extra:true}}),e=>e.code==='EXTERNAL_SKILL_INVALID');
});
test('readExternalState defaults missing preferred to an empty list', (t) => {
  const root=fs.mkdtempSync(path.join(TMP,'engram-ext-compat-')); t.after(()=>{ try{fs.rmSync(root,{recursive:true,force:true});}catch{} }); const file=path.join(root,'state.json'); fs.writeFileSync(file,JSON.stringify({v:1,digests:{},ignored:['x'],disabled:['y']})); assert.deepEqual(readExternalState(file),{digests:{},ignored:['x'],disabled:['y'],preferred:[]});
});

test('skill.external, overlay and fork switches gate commands before any stateFile or draft side effect', async (t) => {
  const f = fixture(t); const rt = await createEngramRuntime({ dataRoot: path.join(f.root, 'data') });
  t.after(async () => { try { await rt.dispose(); } catch {} });
  const state = externalStateFor(f.external); const id = state.entries[0].id; const stateBefore = fs.readFileSync(f.sf, 'utf8');
  const disabled = (action, input, switchId) => assert.throws(() => executeExternalSkillCommand({ external: f.external, runtime: rt, action, input }), (error) => error.code === 'COMMAND_FEATURE_DISABLED' && error.details && error.details.switchId === switchId);
  rt.services.featureSwitches.setEnabled('skill.external.overlay', false);
  disabled('external.ignore', { id }, 'skill.external.overlay'); disabled('external.acceptChanges', {}, 'skill.external.overlay');
  assert.equal(fs.readFileSync(f.sf, 'utf8'), stateBefore, 'overlay off leaves the stateFile untouched');
  assert.equal(rt.services.skillPack.list().length, 0);
  rt.services.featureSwitches.setEnabled('skill.external.fork', false);
  disabled('external.fork', { id }, 'skill.external.fork'); assert.equal(rt.services.skillPack.list().length, 0, 'fork off creates no draft'); assert.equal(fs.readFileSync(f.sf, 'utf8'), stateBefore);
  rt.services.featureSwitches.setEnabled('skill.external.overlay', true); rt.services.featureSwitches.setEnabled('skill.external.fork', true);
  rt.services.featureSwitches.setEnabled('skill.external', false);
  disabled('external.ignore', { id }, 'skill.external'); disabled('external.fork', { id }, 'skill.external');
  assert.equal(fs.readFileSync(f.sf, 'utf8'), stateBefore); assert.equal(rt.services.skillPack.list().length, 0);
  rt.services.featureSwitches.setEnabled('skill.external', true);
  const out = executeExternalSkillCommand({ external: f.external, runtime: rt, action: 'external.ignore', input: { id } }); assert.equal(out.changed, true); assert.equal(out.state.entries[0].status, 'ignored');
});
