import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { createHostPlugin, createViewResource, ENGRAM_VIEW_PATH, ENGRAM_COMMAND_PATH } from '../host-plugin-core.js';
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
  const commands=[]; const origInject=ctx.inject; ctx.inject=function(services,cb){ if(services.includes('commands')){ cb({ effect(fn){effects.push(fn());}, commands:{register(d){commands.push(d);return ()=>{};}} }); return; } return origInject.call(this,services,cb); };
  plugin.apply(ctx,{dataRoot:root, replaceOfficialSkills:true, externalSkillRoots:[extRoot], disabledExternalSkills:['External Good']});
  assert.equal(registered.length,5); assert.deepEqual(registered.map(d=>d.name),['engram_find','engram_open','engram_read','engram_feedback','engram_sleep']); assert.equal(typeof handlers['agent/pre-step'],'function');
  assert.equal(providers.length,1); assert.equal(providers[0].name,'engram'); const cands=await providers[0].list({}); assert.equal(cands.length,1); assert.ok(cands[0].name.startsWith('test-discipline-')); assert.equal(cands[0].provider,'engram'); assert.equal(cands[0].invocation.modelInvocable,true); const loaded=await providers[0].get(cands[0],{}); assert.ok(loaded.content.includes('Close handles before delete.')); assert.equal(loaded.content.includes('name:'),false);
  const first=userMessage('q1','Hyperion launch protocol'); const base1={kind:'continue',messages:[first]};
  const out1=await handlers['agent/pre-step']({agent:{},messages:[first]},async()=>base1);
  assert.equal(out1.messages.length,2); assert.equal(made.length,1); assert.ok(invalidations>=1,'pre-step invalidates the DSH skill cache'); assert.equal(made[0].source.kind,'engram-disclosure'); assert.ok(made[0].content[0].text.includes('v1.'));
  const out2=await handlers['agent/pre-step']({agent:{},messages:[first]},async()=>base1); assert.equal(out2.messages.length,2);
  assert.equal(commands.length,1); assert.equal(commands[0].name,'engram'); assert.equal(commands[0].recordInput,false);
  const listed=await commands[0].handler({rawInput:''}); assert.equal(listed.kind,'success'); assert.ok(listed.text.includes('Test-Discipline'));
  const searched=await commands[0].handler({rawInput:'search Hyperion launch protocol'}); assert.equal(searched.kind,'success'); assert.ok(/Engram matches|could not/i.test(searched.text) || searched.text.includes('no matching'));
  const badUsage=await commands[0].handler({rawInput:'nonsense'}); assert.equal(badUsage.kind,'error');
  assert.equal(routes.length,2);
  const viewRoute=routes.find(r=>r.path===ENGRAM_VIEW_PATH); const commandRoute=routes.find(r=>r.path===ENGRAM_COMMAND_PATH);
  assert.ok(viewRoute && commandRoute); assert.equal(viewRoute.kind,'exact'); assert.equal(viewRoute.auth,'required'); assert.equal(commandRoute.kind,'exact'); assert.equal(commandRoute.auth,'required');
  const vr=await viewRoute.resource(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager')); assert.equal(vr.status,200); const vj=await vr.json(); assert.equal(vj.ok,true); assert.equal(vj.view.external.indexedCount,1); assert.equal(vj.view.external.disabledCount,1); assert.equal(vj.view.external.entries[0].status,'disabled');
  const bad=await viewRoute.resource(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=nope')); assert.equal(bad.status,400);
  const fake=(method,body,ct='application/json')=>{ const res={status:0,headers:{},body:'',setHeader(k,v){this.headers[k]=v;},writeHead(s,h){this.status=s;this.headers={...this.headers,...h};},end(b){this.body=b||'';}}; const req={method,headers:{'content-type':ct},async *[Symbol.asyncIterator](){ if(body!==undefined) yield Buffer.from(body); }}; return {req,res}; };
  const m1=fake('GET'); await commandRoute.handler(m1.req,m1.res); assert.equal(m1.res.status,405);
  const m2=fake('POST','notjson'); await commandRoute.handler(m2.req,m2.res); assert.equal(m2.res.status,400); assert.equal(JSON.parse(m2.res.body).error,'ENGRAM_COMMAND_BODY_INVALID');
  const m3=fake('POST',JSON.stringify({action:'nope',input:{}})); await commandRoute.handler(m3.req,m3.res); assert.equal(m3.res.status,400); assert.equal(JSON.parse(m3.res.body).error,'COMMAND_UNKNOWN');
  const m4=fake('POST',JSON.stringify({action:'controls.setEnabled',input:{}})); await commandRoute.handler(m4.req,m4.res); assert.equal(m4.res.status,400); assert.equal(JSON.parse(m4.res.body).error,'COMMAND_INVALID');
  const m5=fake('POST','{}','text/plain'); await commandRoute.handler(m5.req,m5.res); assert.equal(m5.res.status,415);
  const sendCommand=async(action,input)=>{ const m=fake('POST',JSON.stringify({action,input})); await commandRoute.handler(m.req,m.res); return { status:m.res.status, body:JSON.parse(m.res.body) }; };
  const extId=vj.view.external.entries[0].id;
  let externalReply=await sendCommand('external.ignore',{id:extId}); assert.equal(externalReply.status,200); assert.equal(externalReply.body.result.changed,true);
  let externalView=await (await viewRoute.resource(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager'))).json(); assert.equal(externalView.view.external.entries[0].status,'ignored'); assert.equal(externalView.view.external.ignoredCount,1); assert.equal(externalView.view.external.indexedCount,0); assert.ok(Array.isArray(externalView.view.external.actions));
  externalReply=await sendCommand('external.restore',{id:extId}); assert.equal(externalReply.status,200); assert.equal(externalReply.body.result.state.entries[0].status,'disabled');
  externalReply=await sendCommand('external.ignore',{id:'missing'}); assert.equal(externalReply.status,404); assert.equal(externalReply.body.error,'EXTERNAL_SKILL_NOT_FOUND');
  externalReply=await sendCommand('external.ignore',{id:extId,extra:true}); assert.equal(externalReply.status,400); assert.equal(externalReply.body.error,'EXTERNAL_SKILL_INVALID');
  externalReply=await sendCommand('controls.setEnabled',{id:'ui.skill-manager',enabled:false}); assert.equal(externalReply.status,200); externalReply=await sendCommand('external.enable',{id:extId}); assert.equal(externalReply.status,409); assert.equal(externalReply.body.error,'COMMAND_FEATURE_DISABLED'); externalReply=await sendCommand('controls.setEnabled',{id:'ui.skill-manager',enabled:true}); assert.equal(externalReply.status,200);
  externalView=await (await viewRoute.resource(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager'))).json(); assert.equal(externalView.view.external.entries[0].status,'disabled');
  const offline=await createViewResource({getRuntime:async()=>null})(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=inbox')); assert.equal(offline.status,503);

  const defs=Object.fromEntries(registered.map(d=>[d.name,d])); const found=await defs.engram_find.execute({intent:'Hyperion launch protocol'}); assert.equal(found.status,'ok'); assert.ok(Array.isArray(found.results));
  const ref=found.results[0].ref; const opened=await defs.engram_open.execute({ref}); assert.equal(opened.tier,2); const body=await defs.engram_read.execute({ref,full:true}); assert.equal(body.tier,3); assert.ok(body.content.includes('brass telescope'));
  await effects[0](); assert.equal(fs.existsSync(root),true,'dispose keeps caller data directory'); assert.doesNotThrow(()=>fs.rmSync(root,{recursive:true,force:true}),'kernel files are closed after dispose');
  for(const f of fs.readdirSync(TMP).filter(x=>x.startsWith('engram-k8c2-wiring-'))){ try{fs.rmSync(path.join(TMP,f),{recursive:true,force:true});}catch{} }
});

test('host wiring external roots feed T2 metadata and T3 content into real tools and reject changed refs', async (t) => {
  const root=fs.mkdtempSync(path.join(TMP,'engram-ext-disclosure-')); const extRoot=path.join(root,'external-fixtures'); const sourceFile=path.join(extRoot,'ext-orion','SKILL.md');
  fs.mkdirSync(path.dirname(sourceFile),{recursive:true});
  const markdown=['---','name: Orion External','description: Orion external calibration handbook with prism notes.','whenToUse: When calibrating an external Orion probe.','tags: ["orion", "external"]','---','## Required External Steps','EXTERNAL-REQUIRED-BODY-MARKER','## Optional Notes <!-- engram:optional -->','EXTERNAL-OPTIONAL-BODY-MARKER'].join('\n');
  fs.writeFileSync(sourceFile,markdown);
  const seed=await createEngramRuntime({dataRoot:root});
  const selfSkill=seed.services.skillPack.draft({name:'House Discipline',description:'How the house keeps its loop closed',body:'Close the loop before deleting.\n\n## Steps\nSELF-BODY-MARKER',userInvocable:true});
  seed.services.skillPack.activate({nodeId:selfSkill.id,expectedRevision:selfSkill.revision,reviewer:'fixture'});
  const hiddenSkill=seed.services.skillPack.draft({name:'Operator Only',description:'Not for direct user calls',body:'OPERATOR-ONLY-BODY',userInvocable:false});
  seed.services.skillPack.activate({nodeId:hiddenSkill.id,expectedRevision:hiddenSkill.revision,reviewer:'fixture'}); await seed.dispose();
  const effects=[]; const registered=[]; const commands=[]; let released=false;
  t.after(async()=>{ if(!released){ try{await effects[0]?.();}catch{} } try{fs.rmSync(root,{recursive:true,force:true});}catch{} });
  const ctx={ effect(fn){effects.push(fn());}, tools:{register(d){registered.push(d);return ()=>{};}}, skills:{registerProvider(){return ()=>{};}}, on(){return ()=>{};}, inject(services,cb){ if(services.includes('commands')) cb({effect(fn){effects.push(fn());},commands:{register(d){commands.push(d);return ()=>{};}}}); }, logger:{error(){},warn(){}} };
  const plugin=createHostPlugin({defineTool:(spec)=>spec,createUserMessage:(input)=>input}); plugin.apply(ctx,{dataRoot:root,externalSkillRoots:[extRoot],autoSleep:false});
  const defs=Object.fromEntries(registered.map(d=>[d.name,d]));
  const found=await defs.engram_find.execute({intent:'Orion external calibration handbook'}); assert.equal(found.status,'ok'); const hit=found.results.find(r=>r.source==='external'); assert.ok(hit);
  assert.equal(hit.kind,'skill'); assert.equal(JSON.stringify(found).includes('EXTERNAL-REQUIRED-BODY-MARKER'),false);
  const opened=await defs.engram_open.execute({ref:hit.ref}); assert.equal(opened.tier,2); assert.equal(opened.source,'external'); assert.equal(opened.metadata.name,'Orion External'); assert.equal(JSON.stringify(opened).includes('EXTERNAL-REQUIRED-BODY-MARKER'),false);
  const optional=opened.metadata.sections.find(s=>s.title==='Optional Notes'); assert.equal(optional.required,false);
  const full=await defs.engram_read.execute({ref:hit.ref,full:true}); assert.equal(full.tier,3); assert.ok(full.content.includes('EXTERNAL-REQUIRED-BODY-MARKER')); assert.ok(full.content.includes('EXTERNAL-OPTIONAL-BODY-MARKER'));
  const selected=await defs.engram_read.execute({ref:hit.ref,sections:[optional.id]}); assert.ok(selected.content.includes('EXTERNAL-REQUIRED-BODY-MARKER')); assert.ok(selected.content.includes('EXTERNAL-OPTIONAL-BODY-MARKER'));
  assert.equal(commands.length,1); assert.equal(commands[0].name,'engram'); const runCommand=async(rawInput)=>commands[0].handler({rawInput});
  const listed=await runCommand(''); assert.equal(listed.kind,'success'); assert.ok(listed.text.includes('House Discipline')); assert.ok(listed.text.includes('Orion External')); assert.ok(listed.text.includes('[engram]')); assert.ok(listed.text.includes('[engram-external]')); assert.equal(listed.text.includes('Operator Only'),false);
  const extLine=listed.text.split('\n').find((line)=>line.includes('Orion External')); const extAlias=extLine.match(/^- (\S+)/)[1];
  const showSelf=await runCommand('show House Discipline'); assert.equal(showSelf.kind,'success'); assert.ok(showSelf.text.includes('SELF-BODY-MARKER')); assert.ok(showSelf.text.includes('[engram]')); assert.equal(showSelf.text.includes('description:'),false);
  const showExternal=await runCommand('show orion external'); assert.equal(showExternal.kind,'success'); assert.ok(showExternal.text.includes('EXTERNAL-REQUIRED-BODY-MARKER')); assert.ok(showExternal.text.includes('[engram-external]'));
  const showAlias=await runCommand('show '+extAlias); assert.equal(showAlias.kind,'success'); assert.ok(showAlias.text.includes('EXTERNAL-OPTIONAL-BODY-MARKER'));
  assert.match((await runCommand('show Operator Only')).text,/not user-invocable/); assert.match((await runCommand('show Missing Skill')).text,/not found/); assert.equal((await runCommand('show')).kind,'error'); assert.equal((await runCommand('nonsense')).kind,'error');
    fs.appendFileSync(sourceFile,'\nEXTERNAL-CHANGED-BODY-MARKER');
  const after=await defs.engram_find.execute({intent:'Orion external calibration handbook'}); assert.equal(after.results.length,0,'changed external entry is omitted from find');
  await assert.rejects(()=>defs.engram_open.execute({ref:hit.ref}),err=>err.code==='DISCLOSURE_CONTENT_CHANGED');
  await assert.rejects(()=>defs.engram_read.execute({ref:hit.ref,full:true}),err=>err.code==='DISCLOSURE_CONTENT_CHANGED');
  const changedShow=await runCommand('show Orion External'); assert.equal(changedShow.kind,'error'); assert.match(changedShow.text,/not found/);
  await effects[0](); released=true; assert.doesNotThrow(()=>fs.rmSync(root,{recursive:true,force:true}));
});

test('auto sleep runs on turn/end through injected host LLM and advances the runtime cursor', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const root=fs.mkdtempSync(path.join(TMP,'engram-k8c2-wiring-')); t.after(()=>{ try{fs.rmSync(root,{recursive:true,force:true});}catch{} });
  const handlers={}; const effects=[]; let llmCalls=0; const prompts=[]; const warnings=[];
  const llm={ async *stream(opts){ llmCalls+=1; prompts.push(opts); yield {type:'text-delta',text:'{"items":[]}'}; yield {type:'usage',usage:{inputTokens:1,outputTokens:1,totalTokens:2}}; yield {type:'finish',reason:{kind:'stop'}}; } };
  const ctx={ effect(fn){effects.push(fn());}, tools:{register(){return()=>{};}}, skills:{registerProvider(){return()=>{};}}, on(ev,h){handlers[ev]=h;return()=>{};}, inject(services,cb){ if(services.includes('llm')) cb({llm,agentDefaultModel:{currentSelection(){return {provider:'fake',model:'fake-model'};}}}); else if(services.includes('sessions')) cb({on(ev,h){handlers[ev]=h;return()=>{};}}); }, logger:{error(){},warn(){warnings.push([...arguments].map(String).join(' '));}} };
  const plugin=createHostPlugin({defineTool:(s)=>s,createUserMessage:(i)=>i}); plugin.apply(ctx,{dataRoot:root});
  await new Promise(r=>setTimeout(r,300)); assert.equal(typeof handlers['session/event'],'function');
  const session={id:'s1',events:[{type:'user/message',seq:1,time:'t1',data:{source:{kind:'user'},content:[{type:'text',text:'Remember: my dog is Biscuit.'}]}}]};
  handlers['session/event'](session,{type:'turn/end',seq:2,time:'t2'});
  let cursor=null; for(let i=0;i<80;i++){ await new Promise(r=>setTimeout(r,50)); try{ const db=new DatabaseSync(path.join(root,'engram.db'),{readOnly:true}); const row=db.prepare('SELECT cursor FROM engram_sleep_cursors WHERE source_id=?').get('dsh-session'); db.close(); if(row){cursor=row.cursor;break;} }catch{} }
  assert.ok(llmCalls>=1,'host LLM stream called for sleep extraction'); assert.equal(prompts[0].provider,'fake'); assert.equal(prompts[0].model,'fake-model'); assert.ok(prompts[0].messages[0].content[0].text.includes('Biscuit')); assert.equal(cursor,'s1:2'); assert.equal(warnings.length,0,warnings.join('\n'));
  await effects[0]();
});

test('external digest baseline persists changed/missing and accepts a new baseline', async (t) => {
  const tmp=fs.mkdtempSync(path.join(TMP,'engram-ext-state-')); t.after(()=>{try{fs.rmSync(tmp,{recursive:true,force:true});}catch{}}); const extRoot=path.join(tmp,'ext'); fs.mkdirSync(path.join(extRoot,'x'),{recursive:true}); const sf=path.join(tmp,'state.json'); const mk=()=>fs.writeFileSync(path.join(extRoot,'x','SKILL.md'),'---\nname: X\ndescription: D\n---\n'+(globalThis.__d||'one')); mk();
  const rt={services:{clientAdapter:{getView:()=>({enabled:true,view:'skill-manager',data:{items:[]}})}}}; const resource=(accept)=>createViewResource({getRuntime:async()=>rt,external:{roots:[extRoot],stateFile:sf,acceptChanges:accept}});
  let j=await (await resource(false)(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager'))).json(); assert.equal(j.view.external.entries[0].status,'active'); assert.ok(fs.existsSync(sf));
  globalThis.__d='two'; mk(); j=await (await resource(false)(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager'))).json(); assert.equal(j.view.external.entries[0].status,'changed');
  j=await (await resource(false)(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager'))).json(); assert.equal(j.view.external.entries[0].status,'changed');
  j=await (await resource(true)(new Request('http://local'+ENGRAM_VIEW_PATH+'?name=skill-manager'))).json(); assert.equal(j.view.external.entries[0].status,'active');
});
