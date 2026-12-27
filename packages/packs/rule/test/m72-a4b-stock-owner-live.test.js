// M7.2a4b live memory owner uniqueness verification tests (read-only snapshot).
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { DatabaseSync } from 'node:sqlite';
import { inventoryFromDatabase, sha256File } from '../../../../scripts/m72/rule-stock-inventory.mjs';
import { STOCK_SCHEMA, DECISION_SCHEMA, stockContentHash, approvalBlockedReasons, planStockDecisions } from '../../../../scripts/m72/rule-stock-core.mjs';
import { MEMORY_OWNER_POLICY_VERSION } from '../../../../scripts/m72/rule-stock-owner.mjs';
const TITLES={1:'同类问题顺手修',3:'汇报频率偏好',7:'清理后对账'};
const MEMORIES=[
  ['m-1','顺便修掉同类问题','用户希望遇到类似问题时顺便一并修掉，而不是只留表面修改。'],
  ['m-3','减少过程汇报偏好','用户偏好减少过程汇报以节省开销：只在关键签收时汇报。'],
  ['m-7a','磁盘清理偏好','用户偏好Windows磁盘排查用robocopy，清理后必须复扫对账，保留容量账本。'],
  ['m-7b','清理边界','用户只清理自己清楚用途的大块文件，不做盲目删除。'],
];
function fixture(t,{memories=MEMORIES}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a4b-owner-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); const dbPath=path.join(dir,'engram.db');
  const db=new DatabaseSync(dbPath);
  db.exec('CREATE TABLE gam_nodes(id TEXT PRIMARY KEY,type_id TEXT,schema_version INTEGER,revision INTEGER,state TEXT,created_at TEXT,updated_at TEXT); CREATE TABLE gam_node_revisions(node_id TEXT,revision INTEGER,data_json TEXT,actor TEXT,reason TEXT,created_at TEXT);');
  const rows=[];
  for(let n=1;n<=29;n++){ const title=TITLES[n]??('旧规则'+n); const text='规则内容'+n; const data={title,text,scope:'project'}; const id='r'+n;
    db.prepare('INSERT INTO gam_nodes VALUES (?,?,?,?,?,?,?)').run(id,'rule.directive',1,1,'draft','x','y');
    db.prepare('INSERT INTO gam_node_revisions VALUES (?,?,?,?,?,?)').run(id,1,JSON.stringify(data),'ui:inbox','m72-a4','x');
    rows.push({n,title,text,class:n%2?'A':'B',suggestion:'批准',note:''});
  }
  for(const [id,title,text] of memories){ db.prepare('INSERT INTO gam_nodes VALUES (?,?,?,?,?,?,?)').run(id,'memory.fact',1,1,'active','x','y'); db.prepare('INSERT INTO gam_node_revisions VALUES (?,?,?,?,?,?)').run(id,1,JSON.stringify({title,text,scope:'global'}),'user','manual','x'); }
  db.close(); return {dir,dbPath,classification:{rows}};
}
function load(f,options={}){ return inventoryFromDatabase(f.dbPath,{classification:f.classification,...options}); }
function decision(inv,n,over={}){ const row=inv.rows.find((r)=>r.n===n); return {seq:1,n,nodeId:row.nodeId,contentHash:row.contentHash,expectedRevision:1,action:'approve',reason:'user choice',decidedBy:'alice',decidedAt:'2026-12-27T00:00:00Z',recall:{positions:['task-before'],text:'规则提醒内容'},...over}; }
function plan(inv,n,over={}){ return planStockDecisions(inv,[{schema:DECISION_SCHEMA,inventorySha256:inv.ledgerSha256},decision(inv,n,over)]); }

test('a4b-own-1 inventory live read-only memory query classifies #1/#3 unique and #7 composite, ignoring static preflight authority', (t) => {
  const f=fixture(t); const inv=load(f,{preflight:{overlaps:[{ruleNo:1,status:'fake'}],memoryOwner:{fake:true}}}); const owner=inv.preflight.memoryOwner;
  assert.equal(owner.policyVersion,MEMORY_OWNER_POLICY_VERSION); assert.equal(owner.source,'live-readonly-query'); assert.equal(owner.readOnly,true); assert.equal(owner.activeMemoryTotal,4);
  assert.equal(owner.rules['1'].status,'unique'); assert.equal(owner.rules['1'].count,1); assert.deepEqual(owner.rules['1'].owners.map((o)=>o.id),['m-1']);
  assert.equal(owner.rules['3'].status,'unique'); assert.deepEqual(owner.rules['3'].owners.map((o)=>o.id),['m-3']);
  assert.equal(owner.rules['7'].status,'not-unique'); assert.equal(owner.rules['7'].mode,'composite'); assert.equal(owner.rules['7'].count,2); assert.deepEqual(owner.rules['7'].owners.map((o)=>o.id),['m-7a','m-7b']);
  assert.equal(inv.preflight.source,'live-readonly-query'); assert.equal(inv.preflight.memoryOwner.fake,undefined);
});

test('a4b-own-2 #1 unique owner unlocks approve only with exact memoryOwnerResolution', (t) => {
  const f=fixture(t); const inv=load(f);
  assert.equal(plan(inv,1,{memoryOwnerResolution:'m-1'}).items[0].status,'planned'); assert.equal(plan(inv,1,{memoryOwnerResolution:'m-1'}).blocked,0);
  const missing=plan(inv,1); assert.equal(missing.blocked,1); assert.equal(missing.items[0].blockedReason,'memory-owner-resolution-mismatch');
  const wrong=plan(inv,1,{memoryOwnerResolution:'m-3'}); assert.equal(wrong.blocked,1); assert.equal(wrong.items[0].blockedReason,'memory-owner-resolution-mismatch');
  assert.ok(approvalBlockedReasons(1,inv).includes('memory-owner-unique'));
});

test('a4b-own-3 #3 unique owner unlocks approve only with exact memoryOwnerResolution', (t) => {
  const f=fixture(t); const inv=load(f);
  const item=(p)=>p.items.find((x)=>x.n===3);
  assert.equal(item(plan(inv,3,{memoryOwnerResolution:'m-3'})).status,'planned');
  assert.equal(item(plan(inv,3,{memoryOwnerResolution:'m-1'})).blockedReason,'memory-owner-resolution-mismatch');
  assert.equal(item(plan(inv,3)).blockedReason,'memory-owner-resolution-mismatch');
});

test('a4b-own-4 #7 composite owners keep approve blocked while retire and defer remain allowed', (t) => {
  const f=fixture(t); const inv=load(f);
  const item=(p)=>p.items.find((x)=>x.n===7);
  const approve=plan(inv,7,{memoryOwnerResolution:'m-7a'}); assert.equal(approve.blocked,1); assert.equal(item(approve).blockedReason,'memory-owner-not-unique'); assert.ok(item(approve).approvalBlockedReasons.includes('memory-owner-not-unique'));
  const retire=plan(inv,7,{action:'retire',reason:'composite memory owns it',recall:undefined}); assert.equal(retire.blocked,0); assert.equal(item(retire).status,'planned');
  const defer=plan(inv,7,{action:'defer',reason:'leave for memory owner review',recall:undefined}); assert.equal(defer.blocked,0); assert.equal(item(defer).status,'deferred');
});

test('a4b-own-5 #1/#3 verified unique owners also allow retire and defer without resolution', (t) => {
  const f=fixture(t); const inv=load(f);
  for(const n of [1,3]){
    const item=(p)=>p.items.find((x)=>x.n===n);
    const retire=plan(inv,n,{action:'retire',reason:'user supervision',recall:undefined}); assert.equal(retire.blocked,0); assert.equal(item(retire).status,'planned');
    const defer=plan(inv,n,{action:'defer',reason:'later',recall:undefined}); assert.equal(defer.blocked,0); assert.equal(item(defer).status,'deferred');
  }
});

test('a4b-own-6 live memory changes are reflected on the next inventory without inventory mutating memory', (t) => {
  const f=fixture(t); const first=load(f); assert.equal(first.preflight.memoryOwner.rules['1'].status,'unique');
  const db=new DatabaseSync(f.dbPath); db.prepare('INSERT INTO gam_nodes VALUES (?,?,?,?,?,?,?)').run('m-1b','memory.fact',1,1,'active','x','y'); db.prepare('INSERT INTO gam_node_revisions VALUES (?,?,?,?,?,?)').run('m-1b',1,JSON.stringify({title:'顺便修同类问题',text:'第二次遇到同类问题也顺便修掉'}),'user','manual','x'); db.close();
  const second=load(f); assert.equal(second.preflight.memoryOwner.rules['1'].status,'not-unique'); assert.equal(second.preflight.memoryOwner.rules['1'].count,2); assert.equal(plan(second,1,{memoryOwnerResolution:'m-1'}).items[0].blockedReason,'memory-owner-not-unique');
  const db2=new DatabaseSync(f.dbPath); db2.prepare("UPDATE gam_nodes SET state='retired' WHERE id='m-1b'").run(); db2.close();
  const before=sha256File(f.dbPath); const third=load(f); assert.equal(third.preflight.memoryOwner.rules['1'].status,'unique'); assert.equal(sha256File(f.dbPath),before);
});

test('a4b-own-7 memory query failure keeps approve and retire fail-safe blocked while defer passes', (t) => {
  const badMemories=MEMORIES.map((m,i)=>i===0?[m[0],m[1],'bad']:m); const f=fixture(t,{memories:badMemories});
  const db=new DatabaseSync(f.dbPath); db.prepare('UPDATE gam_node_revisions SET data_json=? WHERE node_id=?').run('{broken-json','m-1'); db.close();
  const inv=load(f); const owner=inv.preflight.memoryOwner; assert.equal(owner.available,false); assert.equal(owner.reason,'memory-query-failed'); assert.equal(inv.source.mainDbUnchanged,true);
  const approve=plan(inv,1,{memoryOwnerResolution:'m-1'}); assert.equal(approve.blocked,1); assert.equal(approve.items[0].blockedReason,'memory-owner-verification-unavailable');
  const retire=plan(inv,1,{action:'retire',reason:'x',recall:undefined}); assert.equal(retire.blocked,1); assert.equal(retire.items[0].blockedReason,'memory-owner-verification-unavailable');
  const defer=plan(inv,1,{action:'defer',reason:'x',recall:undefined}); assert.equal(defer.blocked,0); assert.equal(defer.items[0].status,'deferred');
  assert.ok(approvalBlockedReasons(1,inv).includes('memory-owner-verification-unavailable'));
});

test('a4b-own-8 inventory and planning are read-only for source and memory rows', (t) => {
  const f=fixture(t); const before=sha256File(f.dbPath); const inv=load(f); const after=sha256File(f.dbPath);
  assert.equal(before,after); assert.equal(inv.source.mainDbUnchanged,true); assert.equal(inv.source.readOnly,true);
  const db=new DatabaseSync(f.dbPath,{readOnly:true}); try { const states=db.prepare("SELECT state FROM gam_nodes WHERE type_id='memory.fact' ORDER BY id").all(); assert.ok(states.every((r)=>r.state==='active')); const mem=db.prepare("SELECT data_json FROM gam_node_revisions WHERE node_id='m-1'").get(); assert.match(mem.data_json,/顺便一并修掉/); } finally { db.close(); }
  for(const n of [1,3,7]) plan(inv,n,{action:'retire',reason:'plan only',recall:undefined});
  assert.equal(sha256File(f.dbPath),before);
});

test('a4b-own-9 other 26 rules keep legacy-no-recall only and are unaffected by memory owner states', (t) => {
  const f=fixture(t); const inv=load(f);
  for(const n of [2,4,5,6,8,9,10]){ assert.deepEqual(approvalBlockedReasons(n,inv),['legacy-no-recall']); assert.equal(plan(inv,n).items.find((x)=>x.n===n).status,'planned'); }
  assert.equal(inv.rows.filter((r)=>![1,3,7].includes(r.n)).length,26);
});

test('a4b-own-10 policy version, owner ordering and classification are deterministic', (t) => {
  const f=fixture(t); const now=()=>1_800_000_000_000; const a=load(f,{now}); const b=load(f,{now});
  assert.deepEqual(a.preflight.memoryOwner,b.preflight.memoryOwner); assert.equal(a.preflight.memoryOwner.policyVersion,MEMORY_OWNER_POLICY_VERSION);
  assert.deepEqual(a.preflight.memoryOwner.rules['7'].owners.map((o)=>o.id),[...a.preflight.memoryOwner.rules['7'].owners.map((o)=>o.id)].sort());
  assert.deepEqual(a.preflight.memoryOwner.rules['1'].owners.map((o)=>o.id),['m-1']); assert.ok(a.preflight.memoryOwner.rules['7'].owners.every((o)=>o.titleHash && o.textHash));
  assert.equal(a.preflight.memoryOwner.capturedAt,'2027-01-15T08:00:00.000Z');
});
