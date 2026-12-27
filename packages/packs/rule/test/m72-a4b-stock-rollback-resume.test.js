// M7.2a4b rule-stock rollback, resume and journal integration tests.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { DatabaseSync } from 'node:sqlite';
import { bootRule } from './helpers.js';
import { applyStockDecisions, WORK_ROOT } from '../../../../scripts/m72/rule-stock-apply.mjs';
import { STOCK_SCHEMA, DECISION_SCHEMA, stockContentHash } from '../../../../scripts/m72/rule-stock-core.mjs';
import { sha256File } from '../../../../scripts/m72/rule-stock-inventory.mjs';
import { loadApplyState, saveRunState, readAuditChain, appendAuditEvent, STATE_SCHEMA } from '../../../../scripts/m72/rule-stock-journal.mjs';
import { createEngramRuntime } from '../../../../packages/adapters/dsh-engram/src/index.js';

async function setup(t) {
  const b = await bootRule(t);
  const titleA='存量审批测试', textA='用户明确要求：审批后仍留草稿。';
  const titleB='存量退役测试', textB='用户明确要求：重复项可以退役。';
  const oldA=b.gate.submit({kind:'node.create',typeId:'rule.directive',schemaVersion:1,data:{title:titleA,text:textA}});
  const oldB=b.gate.submit({kind:'node.create',typeId:'rule.directive',schemaVersion:1,data:{title:titleB,text:textB}});
  await b.kernel.dispose();
  fs.mkdirSync(WORK_ROOT,{recursive:true});
  const work=fs.mkdtempSync(path.join(WORK_ROOT,'a4b-'));
  t.after(()=>{ try { fs.rmSync(work,{recursive:true,force:true}); } catch {} });
  const source=path.join(b.root,'engram.db'); const clone=path.join(work,'engram.db');
  const rows=[
    {n:2,nodeId:oldA.id,title:titleA,text:textA,contentHash:stockContentHash(titleA,textA),missingRecall:true},
    {n:4,nodeId:oldB.id,title:titleB,text:textB,contentHash:stockContentHash(titleB,textB),missingRecall:true},
  ];
  const inventory={schema:STOCK_SCHEMA,ledgerSha256:'a4b-inv-hash',rows};
  const decisions=[
    {schema:DECISION_SCHEMA,inventorySha256:'a4b-inv-hash'},
    {seq:1,n:2,nodeId:oldA.id,contentHash:rows[0].contentHash,expectedRevision:oldA.revision,action:'approve',reason:'user approved',decidedBy:'tester',decidedAt:'2026-12-27T00:00:00.000Z',recall:{positions:['task-before'],text:'回答前提醒这条规则'}},
    {seq:2,n:4,nodeId:oldB.id,contentHash:rows[1].contentHash,expectedRevision:oldB.revision,action:'retire',reason:'duplicate',decidedBy:'tester',decidedAt:'2026-12-27T00:00:00.000Z'},
  ];
  return { b, source, clone, work, inventory, decisions, oldA, oldB, rows };
}
function writeDecisionFile(dir, decisions) { const p=path.join(dir,'decisions.jsonl'); fs.writeFileSync(p, decisions.map((d)=>JSON.stringify(d)).join('\n')+'\n'); return p; }

test('a4b-rr-1 failure mid-apply automatically restores clone byte-identically and keeps source untouched', async (t) => {
  const s=await setup(t); const sourceHash=sha256File(s.source);
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr1',failAt:1}),/injected apply failure/);
  assert.equal(sha256File(s.clone),sourceHash,'clone restored to pre-apply copy');
  assert.equal(sha256File(s.source),sourceHash,'source never changes');
  const db=new DatabaseSync(s.clone,{readOnly:true}); try { const states=db.prepare("SELECT state,schema_version FROM gam_nodes WHERE type_id='rule.directive' ORDER BY id").all(); assert.equal(states.filter(r=>r.schema_version===2).length,0,'partial @2 draft rolled back'); assert.ok(states.every(r=>r.state==='draft')); } finally { db.close(); }
});

test('a4b-rr-2 rollback records rolled-back state and run-rollback audit without committing receipts', async (t) => {
  const s=await setup(t);
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr2',failAt:1}),/injected/);
  const store=loadApplyState(s.work); const st=store.runs.rr2; assert.equal(st.status,'rolled-back'); assert.ok(st.rolledBackAt); assert.match(st.error,/injected/);
  const chain=readAuditChain(s.work); const events=chain.entries.filter((e)=>e.runId==='rr2').map((e)=>e.event);
  assert.deepEqual(events.slice(0,2),['run-start','item-intent']); assert.ok(events.includes('item-done')); assert.equal(events[events.length-1],'run-rollback'); assert.equal(events.includes('run-commit'),false);
  assert.equal(chain.receipts.length,0,'rollback does not append partial item receipts');
});

test('a4b-rr-3 pause then resume skips done items and completes retire without duplicating approve', async (t) => {
  const s=await setup(t); const pause=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr3',pauseAfter:1});
  assert.equal(pause.paused,true); assert.equal(pause.applied,false);
  assert.equal(loadApplyState(s.work).runs.rr3.status,'paused');
  const afterPauseHash=sha256File(s.clone);
  const done=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr3',resume:true});
  assert.equal(done.applied,true); assert.equal(done.alreadyApplied,undefined); assert.notEqual(sha256File(s.clone),afterPauseHash);
  assert.equal(done.receipts.length,2); assert.equal(loadApplyState(s.work).runs.rr3.status,'committed');
  const db=new DatabaseSync(s.clone,{readOnly:true}); try {
    const nodes=db.prepare("SELECT id,state,schema_version FROM gam_nodes WHERE type_id='rule.directive' ORDER BY id").all();
    assert.equal(nodes.filter(r=>r.schema_version===2).length,1,'approve ran exactly once');
    assert.equal(nodes.find(r=>r.id===s.oldA.id).state,'draft'); assert.equal(nodes.find(r=>r.id===s.oldB.id).state,'retired');
  } finally { db.close(); }
  const events=readAuditChain(s.work).entries.filter((e)=>e.runId==='rr3').map((e)=>e.event);
  for (const ev of ['run-start','item-intent','item-done','run-pause','run-resume','run-commit']) assert.ok(events.includes(ev),ev);
});

test('a4b-rr-4 resume recovers an intent whose retire already committed via full audit token without double retire', async (t) => {
  const s=await setup(t); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr4',pauseAfter:1});
  const token='m72-a4:retire:rr4:4:duplicate';
  const rt=await createEngramRuntime({dataRoot:s.work}); try { rt.services.rulePack.retire({nodeId:s.oldB.id,expectedRevision:s.oldB.revision,reason:token,actor:'ui:inbox'}); } finally { await rt.dispose(); }
  const store=loadApplyState(s.work); const st=store.runs.rr4; st.items[4]={status:'intent',action:'retire',token,decisionHash:'manual-intent',intentAt:new Date().toISOString()}; saveRunState(s.work,st);
  const resumed=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr4',resume:true});
  assert.equal(resumed.applied,true); assert.equal(resumed.receipts.length,2);
  const db=new DatabaseSync(s.clone,{readOnly:true}); try { const oldB=db.prepare('SELECT state,revision FROM gam_nodes WHERE id=?').get(s.oldB.id); assert.equal(oldB.state,'retired'); assert.equal(oldB.revision,2,'retire not repeated'); } finally { db.close(); }
  const done=readAuditChain(s.work).entries.filter((e)=>e.runId==='rr4' && e.event==='item-done' && e.n===4); assert.equal(done.length,1); assert.equal(done[0].recovered,true);
});

test('a4b-rr-5 resuming a committed run is an idempotent no-op with no new receipts or events', async (t) => {
  const s=await setup(t); const first=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr5'});
  const hash=sha256File(s.clone); const chainBefore=readAuditChain(s.work);
  const again=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr5',resume:true});
  assert.equal(again.alreadyApplied,true); assert.equal(again.receipts.length,first.receipts.length); assert.equal(sha256File(s.clone),hash);
  const chainAfter=readAuditChain(s.work); assert.equal(chainAfter.entries.length,chainBefore.entries.length); assert.equal(chainAfter.receipts.length,chainBefore.receipts.length);
});

test('a4b-rr-6 resume rejects mismatched decisions and inventory digests', async (t) => {
  const s=await setup(t); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr6',pauseAfter:1});
  const changed=s.decisions.map((d,i)=>i===2?{...d,reason:'changed after pause'}:d);
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:changed,apply:true,workDir:s.work,runId:'rr6',resume:true}),/decision digest mismatch/);
  const invChanged={...s.inventory,ledgerSha256:'different-hash'}; const decChanged=[{...s.decisions[0],inventorySha256:'different-hash'},s.decisions[1],s.decisions[2]];
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:invChanged,decisions:decChanged,apply:true,workDir:s.work,runId:'rr6',resume:true}),/inventory digest mismatch/);
});

test('a4b-rr-7 resume rejects unknown runId or mismatched clone path', async (t) => {
  const s=await setup(t); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr7',pauseAfter:1});
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'missing',resume:true}),/unknown resume runId/);
  const other=path.join(s.work,'other'); fs.mkdirSync(other,{recursive:true});
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:path.join(other,'engram.db'),inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr7',resume:true}),/clone path mismatch/);
});

test('a4b-rr-8 resume rejects missing or tampered backup', async (t) => {
  const s=await setup(t); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr8',pauseAfter:1});
  const backup=path.join(s.work,'backup-rr8.db'); assert.ok(fs.existsSync(backup));
  fs.appendFileSync(backup,'TAMPER');
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr8',resume:true}),/backup hash mismatch/);
  fs.rmSync(backup,{force:true});
  await assert.rejects(()=>applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr8',resume:true}),/backup missing/);
});

test('a4b-rr-9 explicit rollback restores a paused run and is idempotent on repeat', async (t) => {
  const s=await setup(t); const sourceHash=sha256File(s.source); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr9',pauseAfter:1});
  assert.notEqual(sha256File(s.clone),sourceHash);
  const rb=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr9',rollback:true});
  assert.equal(rb.rolledBack,true); assert.equal(sha256File(s.clone),sourceHash); assert.equal(loadApplyState(s.work).runs.rr9.status,'rolled-back');
  const chain=readAuditChain(s.work); assert.ok(chain.entries.some((e)=>e.runId==='rr9' && e.event==='run-rollback'));
  const again=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr9',rollback:true});
  assert.equal(again.alreadyRolledBack,true);
});

test('a4b-rr-10 rollback removes sqlite sidecars and fails closed if backup is missing', async (t) => {
  const s=await setup(t); const sourceHash=sha256File(s.source); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr10',pauseAfter:1});
  fs.writeFileSync(s.clone+'-wal','stale-wal'); fs.writeFileSync(s.clone+'-shm','stale-shm');
  const rb=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr10',rollback:true});
  assert.equal(rb.cloneHashAfter,sourceHash); assert.equal(fs.existsSync(s.clone+'-wal'),false); assert.equal(fs.existsSync(s.clone+'-shm'),false);
  const s2=await setup(t); await applyStockDecisions({sourceDb:s2.source,cloneDb:s2.clone,inventory:s2.inventory,decisions:s2.decisions,apply:true,workDir:s2.work,runId:'rr10b',pauseAfter:1});
  fs.rmSync(path.join(s2.work,'backup-rr10b.db'),{force:true});
  await assert.rejects(()=>applyStockDecisions({sourceDb:s2.source,cloneDb:s2.clone,inventory:s2.inventory,decisions:s2.decisions,apply:true,workDir:s2.work,runId:'rr10b',rollback:true}),/backup missing/);
});

test('a4b-rr-11 resumed apply still never activates, approves review or confirms a rule', async (t) => {
  const s=await setup(t); await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr11',pauseAfter:1});
  const done=await applyStockDecisions({sourceDb:s.source,cloneDb:s.clone,inventory:s.inventory,decisions:s.decisions,apply:true,workDir:s.work,runId:'rr11',resume:true});
  assert.equal(done.autoActivated,0);
  const db=new DatabaseSync(s.clone,{readOnly:true}); try {
    const newDraft=db.prepare("SELECT id,state,schema_version FROM gam_nodes WHERE type_id='rule.directive' AND schema_version=2").all();
    assert.equal(newDraft.length,1); assert.equal(newDraft[0].state,'draft');
    const active=db.prepare("SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id='rule.directive' AND state='active'").get().n; assert.equal(active,0);
    const approves=db.prepare("SELECT COUNT(*) AS n FROM governance_reviews WHERE node_id=? AND decision='approve'").get(newDraft[0].id).n; assert.equal(approves,0);
  } finally { db.close(); }
  for (const r of done.receipts.filter((x)=>x.status==='draft-created')) { assert.equal(r.activated,false); assert.equal(r.confirmRequested,false); }
});
