import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngramSkillProvider, stripFrontmatter, ENGRAM_SKILL_PROVIDER } from '../host-skill-provider.js';

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function runtime(nodes, txt='---\nname: "X"\n---\nBODY\n') {
  return { services: { featureSwitches: { isEnabled: () => true }, skillPack: { list: () => nodes, read: () => ({ content: txt }) } } };
}
const node = (id, name, extra={}) => ({ id, data: { name, description: 'Desc ' + name, revHash: 'a'.repeat(64), disableModelInvocation: false, userInvocable: true, ...extra } });

test('aliases are valid kebab, unique and stable; non-ascii names derive from node id', async () => {
  const nodes=[node('ccc','Same Name'), node('bbb','Same-Name'), node('aaa','中文技能')];
  const provider=createEngramSkillProvider({getRuntime:async()=>runtime(nodes)});
  assert.equal(provider.name, ENGRAM_SKILL_PROVIDER); const list=await provider.list({}); const names=list.map(c=>c.name);
  assert.ok(names.every(n=>KEBAB.test(n))); assert.equal(new Set(names).size, names.length); assert.deepEqual(names, ['engram-aaa','same-name-bbb','same-name-ccc']); assert.deepEqual((await provider.list({})).map(c=>c.name), names);
  const before = (await provider.list({})).find(c=>c.locator.nodeId==='ccc'); nodes.splice(1,2);
  assert.equal((await provider.list({}))[0].name, 'same-name-ccc'); const still = await provider.get(before, {}); assert.ok(still && still.content.includes('BODY')); assert.equal(still.name, 'same-name-ccc');
});

test('invocation policy and optional whenToUse mirror active node data', async () => {
  const nodes=[node('a','Demo',{whenToUse:'When demo',disableModelInvocation:true,userInvocable:false,tags:['x']})];
  const p=await createEngramSkillProvider({getRuntime:async()=>runtime(nodes)}).list({}); const c=p[0];
  assert.deepEqual(c.invocation,{modelInvocable:false,userInvocable:false}); assert.equal(c.whenToUse,'When demo'); assert.equal(c.provider,'engram'); assert.equal(c.source,'engram'); assert.equal(c.locator.revHash,'a'.repeat(64));
});

test('get strips frontmatter and rejects stale revHash or removed skill', async () => {
  const nodes=[node('a','Demo')]; const provider=createEngramSkillProvider({getRuntime:async()=>runtime(nodes)}); const c=(await provider.list({}))[0];
  const d=await provider.get(c,{}); assert.equal(d.content,'BODY\n'); assert.equal(d.name,c.name); assert.equal(d.content.includes('name:'),false);
  assert.equal(await provider.get({...c,locator:{...c.locator,revHash:'b'.repeat(64)}},{}),undefined);
  nodes.length=0; assert.equal(await provider.get(c,{}),undefined);
});

test('skill.pack off makes active list empty, and stripFrontmatter handles no-frontmatter text', async () => {
  const rt=runtime([node('a','Demo')]); rt.services.featureSwitches.isEnabled=()=>false; const p=createEngramSkillProvider({getRuntime:async()=>rt}); assert.deepEqual(await p.list({}),[]);
  const pExt=createEngramSkillProvider({getRuntime:async()=>rt,getExternalState:async()=>({entries:[{id:'0:ext',name:'Ext',description:'D',digest:'d',status:'active',sourcePath:'x'}]})}); assert.deepEqual(await pExt.list({}),[],'pack off hides external candidates too');
  assert.equal(stripFrontmatter('plain body'),'plain body'); assert.equal(stripFrontmatter('---\nname: x\n---\nB'),'B');
});

test('provider lists active external skills and get verifies digest before reading', async () => {
  const state={entries:[{id:'0:ext',name:'Ext Skill',description:'Ext desc',digest:'d1',status:'active',kind:'directory',sourcePath:'x',disableModelInvocation:false,userInvocable:true,tags:['t']},{id:'1:shadow',name:'Shadow',description:'S',digest:'d2',status:'shadowed',sourcePath:'y'}]};
  const p=createEngramSkillProvider({getRuntime:async()=>runtime([]),getExternalState:async()=>state,readExternalBody:(e)=>{assert.equal(e.id,'0:ext'); return '---\nname: X\n---\nEXT BODY\n';}});
  const c=(await p.list({})); assert.equal(c.length,1); assert.equal(c[0].provider,'engram'); assert.equal(c[0].source,'engram-external'); assert.equal(c[0].locator.externalId,'0:ext'); assert.equal(c[0].invocation.modelInvocable,true); const d=await p.get(c[0],{}); assert.ok(d.content.includes('EXT BODY'));
  state.entries[0].digest='changed'; assert.equal(await p.get(c[0],{}),undefined);
});
