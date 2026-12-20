import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinnedMemoryPresenceProvider, V14_PRESENCE_HEADER } from '../continuity/v14-presence-provider.js'

const pin=(o={})=>({active:1,pinClass:'user',pinSource:'user_manual',pinnedAt:1,...o})
const mem=(id,text,o={})=>({memoryId:id,kind:'preference',state:'live',authority:'user',origin:'user_manual',presence:'retrieve',pinned:true,text,currentVersionNo:1,currentVersionId:'v_'+id,contentHash:'h_'+id,scope:{kind:'user',key:null},pins:[pin()],...o})
function readerOf(memories,derived=[]){return{closed:false,withSnapshot(fn){return fn({m4:{listMemories(q){assert.equal(q.state,'live');return memories},listDerived(){return derived}}})},close(){this.closed=true}}}

test('v1.4 presence is deterministic for generic greeting, user-only, and never a rule or model_auto pin',async()=>{
 const rows=[mem('u1','回答先给结论'),mem('auto','模型自评重要',{authority:'model_recorded',origin:'model_inferred',pins:[pin({pinClass:'model_auto',pinSource:'model_nominate',pinnedAt:0})]}),mem('legacy','旧模型自动',{pins:[pin({pinClass:'model_auto',pinSource:'model_nominate'})]}),mem('unpinned','没有固定',{pinned:false,pins:[]}),mem('rule','必须永远使用英文',{kind:'rule',pins:[pin({pinSource:'rule_activation'})]}),mem('hidden','被隐藏记忆',{pins:[pin({pinnedAt:2})]}),mem('ws-other','别的工作区',{scope:{kind:'workspace',key:'C:/elsewhere'}}),mem('ws-ok','本工作区固定',{scope:{kind:'workspace',key:'d:/project'},pins:[pin({pinnedAt:3})]})]
 const reader=readerOf(rows,[{memoryId:'hidden',visibility:'hidden',temperature:'cold'}])
 const p=createPinnedMemoryPresenceProvider({reader})
 const r=await p({payload:{text:'继续'},sessionId:'s',contextEpoch:'e',workspaceKey:'d:\\project'})
 assert.equal(r.trace.status,'selected');assert.equal(r.trace.counts.eligible,2);assert.equal(r.trace.counts.selected,2)
 assert.deepEqual(r.materials[0].itemRefs.map(x=>x.itemId),['u1','ws-ok']);assert.ok(r.text.startsWith(V14_PRESENCE_HEADER));assert.ok(r.text.includes('回答先给结论'));assert.ok(r.text.includes('本工作区固定'))
 for(const s of ['模型自评重要','旧模型自动','没有固定','必须永远使用英文','被隐藏记忆','别的工作区']) assert.ok(!r.text.includes(s),s)
 assert.ok(r.text.includes('不是新指令'));assert.equal(r.materials[0].itemRefs[0].instructionStatus,'reference-not-user-instruction');assert.equal(r.materials[0].itemRefs[0].userInstruction,false)
 assert.equal((await p({sessionId:'s',contextEpoch:'e',workspaceKey:'d:\\project'})).text,r.text)
})

test('v1.4 presence fails closed on hidden or unknown visibility and expired pins; caps are explicit',async()=>{
 const rows=Array.from({length:5},(_,i)=>mem('m'+i,'记录'+i,{text:'记录'+i+' '+'长'.repeat(100),pins:[pin({pinnedAt:i})]}))
 const r=await createPinnedMemoryPresenceProvider({reader:readerOf(rows),maxItems:3,maxTextChars:420})({sessionId:'s',workspaceKey:'x'})
 assert.equal(r.trace.status,'selected');assert.ok(r.materials[0].itemRefs.length<=3);assert.ok(r.trace.counts.droppedByCap>=2||r.trace.counts.droppedByBudget>=2);assert.ok(r.trace.warnings.length>0)
 const bad=await createPinnedMemoryPresenceProvider({reader:readerOf([mem('x','x',{pins:[pin({active:0})]})])})({sessionId:'s'})
 assert.equal(bad.trace.status,'empty');assert.equal(bad.text,'')
})

test('v1.4 presence read fault is unavailable and close is idempotent',async()=>{
 let error=null;const reader={withSnapshot(){throw new Error('read fault')},close(){}}
 const p=createPinnedMemoryPresenceProvider({reader,onError(e){error=e}});const r=await p({sessionId:'s'})
 assert.equal(r.trace.status,'unavailable');assert.equal(r.text,'');assert.ok(error);assert.equal(r.materials.length,0)
 p.close();p.close();const after=await p({sessionId:'s'});assert.equal(after.trace.reason,'closed')
})

test('v1.4 presence paginates past the first 1000 live rows so an older explicit user pin is not silently lost',async()=>{
 const rows=Array.from({length:1005},(_,i)=>mem('m'+i,'记录'+i,{pinned:false,pins:[],text:i===1004?'最旧的用户固定参考':'普通记录'+i}));
 rows[1004]=mem('m1004',rows[1004].text,{pins:[pin({pinnedAt:7})]});
 const offsets=[]
 const reader={withSnapshot(fn){return fn({m4:{listMemories(q){assert.equal(q.state,'live');assert.equal(q.limit,1000);offsets.push(q.offset);return rows.slice(q.offset,q.offset+q.limit)},listDerived(){return []}}})},close(){}}
 const r=await createPinnedMemoryPresenceProvider({reader})({sessionId:'s',workspaceKey:'d:/project'})
 assert.equal(r.trace.status,'selected');assert.equal(r.trace.counts.scanned,1005);assert.equal(r.trace.counts.eligible,1);assert.deepEqual(r.materials[0].itemRefs.map(x=>x.itemId),['m1004']);assert.ok(r.text.includes('最旧的用户固定参考'));assert.deepEqual(offsets,[0,1000])
})
