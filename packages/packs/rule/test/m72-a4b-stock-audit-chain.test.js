// M7.2a4b persistent append-only audit chain tests.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { DatabaseSync } from 'node:sqlite';
import { bootRule } from './helpers.js';
import { appendReceipts, appendAuditEvent, readAuditChain, journalPaths, chainReceipts, AUDIT_SCHEMA, STATE_SCHEMA } from '../../../../scripts/m72/rule-stock-journal.mjs';
import { applyStockDecisions, WORK_ROOT } from '../../../../scripts/m72/rule-stock-apply.mjs';
import { writeApplyAudit } from '../../../../scripts/m72/rule-stock-cli.mjs';
import { STOCK_SCHEMA, DECISION_SCHEMA, stockContentHash } from '../../../../scripts/m72/rule-stock-core.mjs';
function tmp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'a4b-journal-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}

test('a4b-ac-1 receipts append across runs without overwrite and prev hash links previous run head', (t) => {
  const work=tmp(t); appendReceipts(work,[{runId:'r1',n:2,status:'draft-created'},{runId:'r1',n:4,status:'retired'}]);
  const first=readAuditChain(work); const r2=appendReceipts(work,[{runId:'r2',n:6,status:'deferred',written:false}]);
  assert.equal(r2.added[0].prevReceiptHash,first.finalReceiptHash);
  const lines=fs.readFileSync(journalPaths(work).receipts,'utf8').trim().split('\n'); assert.equal(lines.length,3);
  const chain=readAuditChain(work); assert.equal(chain.receipts.length,3); assert.equal(chain.receipts[0].runId,'r1'); assert.equal(chain.receipts[2].runId,'r2'); assert.equal(chain.head.finalReceiptHash,r2.added[0].receiptHash);
});

test('a4b-ac-2 audit head is schema v2 with append counts, final hashes and run event summaries', (t) => {
  const work=tmp(t); appendAuditEvent(work,{runId:'r1',event:'run-start'}); appendAuditEvent(work,{runId:'r1',event:'run-commit'});
  const head=readAuditChain(work).head; assert.equal(head.schema,AUDIT_SCHEMA); assert.equal(head.count,0); assert.equal(head.finalReceiptHash,null); assert.equal(head.entryCount,2); assert.match(head.finalEntryHash,/^[0-9a-f]{64}$/);
  assert.equal(head.runs.length,1); assert.equal(head.runs[0].runId,'r1'); assert.deepEqual(head.runs[0].events,['run-start','run-commit']); assert.equal(head.runs[0].lastEvent,'run-commit');
});

test('a4b-ac-3 tampering receipt content or chain links is detected fail-closed', (t) => {
  const work=tmp(t); appendReceipts(work,[{runId:'r1',n:2,status:'draft-created'}]); const files=journalPaths(work);
  const good=fs.readFileSync(files.receipts,'utf8'); const tampered=good.replace('draft-created','draft-created-EVIL'); fs.writeFileSync(files.receipts,tampered);
  assert.throws(()=>readAuditChain(work),/chain broken/);
  fs.writeFileSync(files.receipts,good); assert.doesNotThrow(()=>readAuditChain(work));
  const r=JSON.parse(good.trim()); r.prevReceiptHash='f'.repeat(64); fs.writeFileSync(files.receipts,JSON.stringify(r)+'\n');
  assert.throws(()=>readAuditChain(work),/chain broken/);
});

test('a4b-ac-4 tampering audit event, seq or head hash is detected fail-closed', (t) => {
  const work=tmp(t); appendAuditEvent(work,{runId:'r1',event:'run-start'}); appendAuditEvent(work,{runId:'r1',event:'item-intent',n:2}); const files=journalPaths(work);
  const good=fs.readFileSync(files.audit,'utf8'); const lines=good.trim().split('\n');
  const badEvent=lines.map((l,i)=>i===0?l.replace('run-start','run-start-EVIL'):l).join('\n')+'\n'; fs.writeFileSync(files.audit,badEvent);
  assert.throws(()=>readAuditChain(work),/hash mismatch/);
  const badSeq=JSON.parse(lines[1]); badSeq.seq=5; fs.writeFileSync(files.audit,lines[0]+'\n'+JSON.stringify(badSeq)+'\n'); assert.throws(()=>readAuditChain(work),/seq|chain broken/);
  fs.writeFileSync(files.audit,good); const head=JSON.parse(fs.readFileSync(files.chain,'utf8')); head.finalEntryHash='0'.repeat(64); fs.writeFileSync(files.chain,JSON.stringify(head)); assert.throws(()=>readAuditChain(work),/head event count\/hash mismatch/);
});

test('a4b-ac-5 run-start/item-intent/item-done/run-commit/run-resume/run-rollback events persist in order', (t) => {
  const work=tmp(t); const events=['run-start','item-intent','item-done','run-commit','run-resume','run-rollback'];
  for (const event of events) appendAuditEvent(work,{runId:'r1',event,...(event==='item-done'?{n:2,receiptHash:'a'.repeat(64)}:{})});
  const chain=readAuditChain(work); assert.deepEqual(chain.entries.map((e)=>e.event),events); assert.deepEqual(chain.entries.map((e)=>e.seq),[1,2,3,4,5,6]);
  assert.equal(chain.entries[2].receiptHash,'a'.repeat(64)); assert.equal(chain.head.runs[0].events.length,6); assert.equal(chain.head.finalEntryHash,chain.entries[5].entryHash);
});

test('a4b-ac-6 approve capture audit carries runId token actor/reason and never creates approve review', async (t) => {
  const b=await bootRule(t); const title='审计链审批',text='用户明确要求：仅生成草稿。'; const old=b.gate.submit({kind:'node.create',typeId:'rule.directive',schemaVersion:1,data:{title,text}}); await b.kernel.dispose();
  fs.mkdirSync(WORK_ROOT,{recursive:true}); const work=fs.mkdtempSync(path.join(WORK_ROOT,'a4b-ac-')); t.after(()=>fs.rmSync(work,{recursive:true,force:true})); const clone=path.join(work,'engram.db');
  const rows=[{n:2,nodeId:old.id,title,text,contentHash:stockContentHash(title,text),missingRecall:true}]; const inv={schema:STOCK_SCHEMA,ledgerSha256:'ac6',rows};
  const dec=[{schema:DECISION_SCHEMA,inventorySha256:'ac6'},{seq:1,n:2,nodeId:old.id,contentHash:rows[0].contentHash,expectedRevision:old.revision,action:'approve',reason:'ok',decidedBy:'tester',decidedAt:'2026-12-27T00:00:00.000Z',recall:{positions:['task-before'],text:'审计链规则'}}];
  const result=await applyStockDecisions({sourceDb:path.join(b.root,'engram.db'),cloneDb:clone,inventory:inv,decisions:dec,apply:true,workDir:work,runId:'ac6'});
  const receipt=result.receipts.find((r)=>r.status==='draft-created'); assert.equal(receipt.runId,'ac6'); assert.equal(receipt.audit.capture.actor,'ui:inbox'); assert.equal(receipt.audit.capture.reason,'m72-a4:approve:ac6:2');
  const chain=readAuditChain(work); const done=chain.entries.find((e)=>e.event==='item-done'); assert.equal(done.audit.actor,'ui:inbox'); assert.equal(done.audit.reason,'m72-a4:approve:ac6:2');
  const db=new DatabaseSync(clone,{readOnly:true}); try { const approves=db.prepare("SELECT COUNT(*) AS n FROM governance_reviews WHERE decision='approve'").get().n; assert.equal(approves,0); const newRow=db.prepare('SELECT state,schema_version FROM gam_nodes WHERE id=?').get(receipt.newId); assert.equal(newRow.state,'draft'); assert.equal(newRow.schema_version,2); } finally { db.close(); }
});

test('a4b-ac-7 retire audit actor/reason token is persisted and reflected in receipt, revision and chain', async (t) => {
  const b=await bootRule(t); const title='审计链退役',text='用户明确要求：退役旧草稿。'; const old=b.gate.submit({kind:'node.create',typeId:'rule.directive',schemaVersion:1,data:{title,text}}); await b.kernel.dispose();
  fs.mkdirSync(WORK_ROOT,{recursive:true}); const work=fs.mkdtempSync(path.join(WORK_ROOT,'a4b-ac-')); t.after(()=>fs.rmSync(work,{recursive:true,force:true})); const clone=path.join(work,'engram.db');
  const rows=[{n:4,nodeId:old.id,title,text,contentHash:stockContentHash(title,text),missingRecall:true}]; const inv={schema:STOCK_SCHEMA,ledgerSha256:'ac7',rows};
  const dec=[{schema:DECISION_SCHEMA,inventorySha256:'ac7'},{seq:1,n:4,nodeId:old.id,contentHash:rows[0].contentHash,expectedRevision:old.revision,action:'retire',reason:'duplicate',decidedBy:'tester',decidedAt:'2026-12-27T00:00:00.000Z'}];
  const result=await applyStockDecisions({sourceDb:path.join(b.root,'engram.db'),cloneDb:clone,inventory:inv,decisions:dec,apply:true,workDir:work,runId:'ac7'});
  const receipt=result.receipts.find((r)=>r.status==='retired'); const token='m72-a4:retire:ac7:4:duplicate'; assert.equal(receipt.audit.retire.actor,'ui:inbox'); assert.equal(receipt.audit.retire.reason,token);
  const db=new DatabaseSync(clone,{readOnly:true}); try { const rev=db.prepare('SELECT actor,reason FROM gam_node_revisions WHERE node_id=? AND revision=?').get(old.id,receipt.revision); assert.equal(rev.actor,'ui:inbox'); assert.equal(rev.reason,token); const state=db.prepare('SELECT state FROM gam_nodes WHERE id=?').get(old.id); assert.equal(state.state,'retired'); } finally { db.close(); }
  const chain=readAuditChain(work); assert.ok(chain.entries.some((e)=>e.event==='item-done' && e.audit.reason===token));
});

test('a4b-ac-8 partial trailing line, invalid JSON, missing head and broken legacy head fail closed', (t) => {
  const work=tmp(t); appendReceipts(work,[{runId:'r1',n:2,status:'x'}]); const files=journalPaths(work); const good=fs.readFileSync(files.receipts,'utf8');
  fs.writeFileSync(files.receipts,good+'{"partial":'); assert.throws(()=>readAuditChain(work),/partial trailing line/);
  fs.writeFileSync(files.receipts,good+'{bad json}\n'); assert.throws(()=>readAuditChain(work),/invalid line/);
  fs.writeFileSync(files.receipts,good); fs.rmSync(files.chain); assert.throws(()=>readAuditChain(work),/audit-chain.json missing/);
  fs.writeFileSync(files.chain,JSON.stringify({schema:'legacy',count:2,finalReceiptHash:JSON.parse(good.trim()).receiptHash})); assert.throws(()=>readAuditChain(work),/legacy audit head mismatch/);
});

test('a4b-ac-9 writeApplyAudit preserves legacy fields and appends receipts instead of overwriting', (t) => {
  const work=tmp(t); const r1={n:2,status:'draft-created',audit:{capture:{actor:'ui:inbox',reason:'m72-a4:approve:2'}},activated:false};
  const report1=writeApplyAudit(work,{applied:true,dryRun:false,receipts:[r1],sourceUnchanged:true,autoActivated:0});
  assert.equal(report1.workDir,work); assert.ok(fs.existsSync(path.join(work,'apply-report.json'))); assert.match(report1.audit.finalReceiptHash,/^[0-9a-f]{64}$/);
  const file1=fs.readFileSync(path.join(work,'receipts.jsonl'),'utf8').trim().split('\n'); assert.equal(file1.length,1); assert.equal(JSON.parse(file1[0]).receiptHash,report1.audit.finalReceiptHash);
  const r2={n:4,status:'retired',audit:{retire:{actor:'ui:inbox',reason:'m72-a4:retire:2'}}}; const report2=writeApplyAudit(work,{applied:true,dryRun:false,receipts:[r1,r2],sourceUnchanged:true,autoActivated:0});
  const file2=fs.readFileSync(path.join(work,'receipts.jsonl'),'utf8').trim().split('\n'); assert.equal(file2.length,2); assert.equal(report2.audit.finalReceiptHash,JSON.parse(file2[1]).receiptHash);
  const chain=readAuditChain(work); assert.equal(chain.head.schema,AUDIT_SCHEMA); assert.equal(chain.head.count,2); assert.equal(chain.head.finalReceiptHash,report2.audit.finalReceiptHash);
});
