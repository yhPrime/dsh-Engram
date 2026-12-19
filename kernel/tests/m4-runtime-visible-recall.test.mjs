import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openEngramRuntime } from '../persistence/engram-runtime.js'
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { M4_ASSOCIATION_SOURCE_KIND, M4_ASSOCIATION_HEADER } from '../continuity/memory-association.js'
import { getContinuityAssemblyTrace } from '../continuity/assembler.js'
import { handleM4 } from '../../ui/api-m4.js'
import { API_PREFIX } from '../../ui/constants.js'
const WS='C:\\Work\\M4RuntimeRecall',SESSION='sess-m4-runtime-recall'
async function callM4(deps,method,suffix,body){const chunks=[];const res={statusCode:0,headers:{},writableEnded:false,destroyed:false,listeners:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(s){if(s)chunks.push(String(s));this.writableEnded=true},on(e,fn){(this.listeners[e]||(this.listeners[e]=[])).push(fn)},removeListener(){},emit(e){for(const fn of (this.listeners[e]||[]).slice())fn()}};const req={async *[Symbol.asyncIterator](){if(body!==undefined)yield Buffer.from(JSON.stringify(body))}};await handleM4({req,res,url:new URL('http://127.0.0.1'+API_PREFIX+'/m4'+suffix),method,deps:{getM4Dependencies:async()=>deps}});return{status:res.statusCode,json:chunks.length?JSON.parse(chunks.join('')):null}}
function makeM1Dir(dir){fs.mkdirSync(dir,{recursive:true});const db=openWriterConnection(primaryDbPath(dir));migrateDatabase(db,{appliedBy:'m4-runtime-test',targetVersion:1});db.close();writeStoreStateAtomic(dir,{v:1,backend:'sqlite',db:PRIMARY_DB_FILENAME,generation:'m4-runtime',schemaVersion:1})}
function targetStub(){const handlers=new Map();return{handlers,on(name,fn){const list=handlers.get(name)||[];list.push(fn);handlers.set(name,list);return()=>{const at=list.indexOf(fn);if(at>=0)list.splice(at,1)}}}}
function payload(turn,text){return{agent:{id:SESSION,session:{id:SESSION,header:{cwd:WS}}},messages:[{role:'user',content:[{type:'text',text}]}],turn}}
async function invoke(target,turn,text){const listeners=target.handlers.get('agent/pre-step')||[];let next=async()=>({kind:'accept',messages:[{id:'host-user',role:'user',content:[{type:'text',text}],source:{kind:'human-input'}}],systemPrompt:'host'});for(const l of [...listeners].reverse()){const inner=next;next=()=>l(payload(turn,text),inner)}return await next()}
test('M4-RUNTIME-RECALL-01 real plugin-runtime composite gives verified M4 protected memory its visible association material after the card',async(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-engram-m4-runtime-recall-'));t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}});makeM1Dir(dir);
  const seed=await openEngramRuntime({dataDir:dir,actor:'m4-runtime-seed',actorId:'tester',processEpoch:'mep_m4rr_seed'});let created;try{created=await seed.m4.memory.createUser({userId:'alice',kind:'preference',scope:{kind:'workspace',key:normalizeWorkspaceKey(WS)},text:'SQLite 迁移锁超时后回滚事务并重试，然后补充回归验证。',source:'user_manual',requestId:'req-m4-runtime-seed'})}finally{await seed.close()}
  assert.equal(created.memory.pinned,true);
  const audits=[];const handle=await createContinuityPluginRuntime({dataDir:dir,ctx:{sessionQuery:{readSession:async()=>({events:[]})},sessions:{get(){return undefined}}},actorId:'m4-runtime-plugin',candidateProvider:async()=>null,audit:line=>audits.push(String(line))});
  try{
    assert.equal(handle.enabled,true);const target=targetStub();const off=handle.register(target);const decision=await invoke(target,1,'请根据 SQLite 迁移锁超时回滚重试的约定继续处理');assert.equal(decision.kind,'accept');const trace=getContinuityAssemblyTrace(decision);assert.equal(trace.outcome,'appended');
    const assoc=decision.messages.filter(m=>m.source&&m.source.kind===M4_ASSOCIATION_SOURCE_KIND);assert.equal(assoc.length,1,JSON.stringify({sources:decision.messages.map(m=>m.source&&m.source.kind),trace,auditCount:audits.length}));const message=assoc[0];assert.ok(decision.messages.indexOf(message)>0);assert.match(message.content[0].text,new RegExp(M4_ASSOCIATION_HEADER.slice(0,12)));assert.match(message.content[0].text,/SQLite 迁移锁超时后回滚事务并重试/);assert.match(message.content[0].text,/非用户新指令|仅供参照/);assert.equal(message.role,'user');assert.ok(message.source.materialId||message.source.provider,JSON.stringify(message.source));assert.equal(trace.providers.association.count,1);
    const deps=handle.getM4Dependencies();assert.equal(deps.enabled,true);assert.ok(deps.memoryService);assert.equal(handle.getMemoryService(),deps.memoryService);
    const svc=deps.memoryService;const view=await svc.create({type:'preference',scope:{kind:'user',key:'user'},text:'用户偏好：回答时先给结论，再给可核对的证据。',userId:'local-desktop-user'});assert.equal(view.pinned,true);assert.equal(view.type,'preference');assert.equal(view.scope.kind,'user');assert.equal(view.text,'用户偏好：回答时先给结论，再给可核对的证据。');
    const page=await svc.list({limit:20});assert.ok(page.items.some(x=>x.id===view.id));assert.ok(!page.items.some(x=>x.id===created.memoryId),'another user\'s private memory must stay hidden');
    await assert.rejects(()=>svc.create({type:'preference',scope:{kind:'workspace',key:normalizeWorkspaceKey(WS)},text:'无受信上下文不应落盘',userId:'local-desktop-user'}),e=>e.code==='M4_MEMORY_SCOPE_FORBIDDEN');
    await assert.rejects(()=>svc.list({limit:20,userId:'another-user'}),e=>e.code==='M4_MEMORY_FORBIDDEN');
    const edited=await svc.update({id:view.id,baseVersion:view.version,patch:{text:'用户偏好：先给结论，再给可核对的证据与反例。'},userId:'local-desktop-user'});assert.equal(edited.version,2);assert.equal(edited.pinned,true);
    const released=await svc.releasePin({id:view.id,baseVersion:edited.version,confirm:true,userId:'local-desktop-user'});assert.equal(released.pinned,false);
    // Exercise the actual console handler over the actual runtime-bound service.
    const hList=await callM4(deps,'GET','/memories?limit=20');assert.equal(hList.status,200,JSON.stringify(hList.json));assert.equal(hList.json.ok,true);assert.ok(hList.json.data.items.some(x=>x.id===view.id));assert.equal(hList.json.data.items.find(x=>x.id===view.id).version,String(edited.version));assert.equal(hList.json.data.items.find(x=>x.id===view.id).pinned,false);assert.ok(hList.json.data.items.every(x=>x.type!=='rule'));
    const hCreate=await callM4(deps,'POST','/memories',{type:'fact',scope:{kind:'user',key:'user'},text:'用户偏爱先给结论，再给证据。'});assert.equal(hCreate.status,200,JSON.stringify(hCreate.json));const hv=hCreate.json.data;assert.equal(hv.type,'fact');assert.equal(hv.pinned,true);assert.equal(hv.version,'1');assert.deepEqual(hv.scope,{kind:'user',key:'user'});
    const hPatch=await callM4(deps,'PATCH','/memories/'+hv.id,{baseVersion:hv.version,text:'用户偏爱先给结论，再给可核对的证据。'});assert.equal(hPatch.status,200,JSON.stringify(hPatch.json));assert.equal(hPatch.json.data.version,'2');assert.equal(hPatch.json.data.pinned,true);
    const hRelease=await callM4(deps,'POST','/memories/'+hv.id+'/release-pin',{baseVersion:hPatch.json.data.version,confirm:true});assert.equal(hRelease.status,200,JSON.stringify(hRelease.json));assert.equal(hRelease.json.data.pinned,false);assert.equal(hRelease.json.data.version,'2');assert.equal(hRelease.json.data.lifecycle.visibility,'visible'); // release preserves derived visibility; later governance decides recall retirement
    const afterRelease=await svc.get({id:hv.id});assert.equal(afterRelease.pinned,false);assert.equal(afterRelease.version,2);
    const hDenied=await callM4(deps,'POST','/memories',{type:'fact',scope:{kind:'workspace',key:normalizeWorkspaceKey(WS)},text:'没有受信工作区上下文不能保存'});assert.equal(hDenied.status,403);assert.equal(hDenied.json.error.code,'M4_MEMORY_SCOPE_FORBIDDEN');
    const hErase=await callM4(deps,'POST','/memories/'+hv.id+'/erase/preview',{});assert.equal(hErase.status,503);assert.equal(hErase.json.error.code,'M4_UNAVAILABLE');
    off();assert.equal((target.handlers.get('agent/pre-step')||[]).length,0);
  }finally{await handle.close()}
  const reopen=await openEngramRuntime({dataDir:dir,actor:'m4-runtime-check',actorId:'tester'});try{const got=await reopen.m4.read.getMemory(created.memoryId);assert.equal(got.pinned,true)}finally{await reopen.close()}
})
