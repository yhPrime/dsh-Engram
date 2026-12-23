import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { createHostPlugin, createViewResource, ENGRAM_VIEW_PATH } from '../host-plugin-core.js';
const TMP = 'C:\\Users\\yh\\AppData\\Local\\Temp';
function userMessage(id,text){return {id,role:'user',source:{kind:'user'},content:[{type:'text',text}]};}
test('host wiring core registers 5 tools and real T0 -> T1 -> T2/T3 via actual disclosure gate', async (t) => {
  const root=fs.mkdtempSync(path.join(TMP,'engram-k8c2-wiring-'));
  t.after(()=>{ try{fs.rmSync(root,{recursive:true,force:true});}catch{} });
  const seed=await createEngramRuntime({dataRoot:root});
  const n=seed.services.memoryPack.capture({text:'Hyperion launch protocol requires the brass telescope'});
  seed.services.memoryPack.promote({nodeId:n.id,expectedRevision:n.revision,reviewer:'fixture'});
  const sk=seed.services.skillPack.draft({name:'Test-Discipline', description:'Close handles first', whenToUse:'When testing', body:'Close handles before delete.\n\n## Steps\nDo it.', userInvocable:true});
  seed.services.skillPack.activate({nodeId:sk.id,expectedRevision:sk.revision,reviewer:'fixture'});
  await seed.services.indexEngine.rebuild(); await seed.dispose();
  const effects=[]; const registered=[]; const handlers={}; const providers=[]; const routes=[]; let invalidations=0;
  const ctx={ effect(fn){effects.push(fn());}, tools:{register(d){registered.push(d);return ()=>{};}}, skills:{registerProvider(fn){const p=fn({invalidate(){invalidations+=1;}});providers.push(p);return ()=>{};}}, on(ev,h){handlers[ev]=h;return ()=>{};}, inject(services,cb){ if(services.includes('webServer')) cb({ effect(fn){effects.push(fn());}, webServer:{register(route){routes.push(route);return ()=>{};}} }); }, logger:{error(){},warn(){}} };
  const extRoot=path.join(root,'external-fixtures'); fs.mkdirSync(path.join(extRoot,'ext-good'),{recursive:true}); fs.writeFileSync(path.join(extRoot,'ext-good','SKILL.md'),'---\nname: External Good\ndescription: External fixture\n---\nbody');
  const made=[]; const plugin=createHostPlugin({defineTool:(spec)=>spec, createUserMessage:(input)=>{made.push(input);return {id:'injected-'+made.length,...input};}});
  plugin.apply(ctx,{dataRoot:root, replaceOfficialSkills:true, externalSkillRoots:[extRoot], disabledExternalSkills:['External Good']});
  assert.equal(registered.length,5); assert.deepEqual(registered.map(d=>d.name),['engram_find','engram_open','engram_read','engram_feedback','engram_sleep']); assert.equal(typeof handlers['agent/pre-step'],'function');
  assert.equal(providers.length,1); assert.equal(providers[0].name,'engram'); const cands=await providers[0].list({}); assert.equal(cands.length,1); assert.ok(cands[0].name.startsWith('test-discipline-')); assert.equal(cands[0].provider,'engram'); assert.equal(cands[0].invocation.modelInvocable,true); const loaded=await providers[0].get(cands[0],{}); assert.ok(loaded.content.includes('Close handles before delete.')); assert.equal(loaded.content.includes('name:'),false);
  const first=userMessage('q1','Hyperion launch protocol'); const base1={kind:'continue',messages:[first]};
  const out1=await handlers['agent/pre-step']({agent:{},messages:[first]},async()=>base1);
  assert.equal(out1.messages.length,2); assert.equal(made.length,1); assert.ok(invalidations>=1,'pre-step invalidates the DSH skill cache'); assert.equal(made[0].source.kind,'engram-disclosure'); assert.ok(made[0].content[0].text.includes('v1.'));
  const out2=await handlers['agent/pre-step']({agent:{},messages:[first]},async()=>base1); assert.equal(out2.messages.length,2);
  const defs=Object.fromEntries(registered.map(d=>[d.name,d])); const found=await defs.engram_find.execute({intent:'Hyperion launch protocol'}); assert.equal(found.status,'ok'); assert.ok(Array.isArray(found.results));
  const ref=found.results[0].ref; const opened=await defs.engram_open.execute({ref}); assert.equal(opened.tier,2); const body=await defs.engram_read.execute({ref,full:true}); assert.equal(body.tier,3); assert.ok(body.content.includes('brass telescope'));
  await effects[0](); assert.equal(fs.existsSync(root),true,'dispose keeps caller data directory'); assert.doesNotThrow(()=>fs.rmSync(root,{recursive:true,force:true}),'kernel files are closed after dispose');
  for(const f of fs.readdirSync(TMP).filter(x=>x.startsWith('engram-k8c2-wiring-'))){ try{fs.rmSync(path.join(TMP,f),{recursive:true,force:true});}catch{} }
});