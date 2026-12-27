#!/usr/bin/env node
// M7.2a4b manual stock-rule disposition CLI: read-only inventory, dry-run by default, clone-only draft creation.
// --apply never activates a rule; confirm each draft separately in the rule review console.
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto';
import { inventoryFromDatabase, readInventoryFile, DEFAULT_CLASSIFICATION } from './rule-stock-inventory.mjs';
import { applyStockDecisions, LIVE_DB, WORK_ROOT } from './rule-stock-apply.mjs';
import { DECISION_SCHEMA, planStockDecisions } from './rule-stock-core.mjs';
import { appendReceipts, readAuditChain, journalPaths, sha256Json } from './rule-stock-journal.mjs';
export { DECISION_SCHEMA };
function canonicalExisting(p){ try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } }
export function guardApplySource(source) {
  if (typeof source !== 'string' || source.length===0) throw new Error('apply source is required');
  const p=path.resolve(source);
  if (p===path.resolve(LIVE_DB) || canonicalExisting(p)===canonicalExisting(LIVE_DB)) throw new Error('apply source must not be the live database; use an explicitly supplied snapshot copy instead');
  return p;
}
export function assertNoBatchFlags(args) { for (const a of args) if (['--all','--yes','--accept-suggestions','--accept-all'].includes(a)) throw new Error('batch/automatic decisions are forbidden: '+a); }
export function guardInventoryPath(db) { const p=path.resolve(db); if(p===path.resolve(LIVE_DB)) throw new Error('inventory requires an explicit non-live db path'); if(!fs.existsSync(p)) throw new Error('db not found: '+p); return p; }
export function parseDecisionLedger(text) { const lines=text.split(/\r?\n/u).filter((l)=>l.trim().length>0); const entries=lines.map((l)=>JSON.parse(l)); if(!entries.length||entries[0].schema!==DECISION_SCHEMA) throw new Error('decision ledger schema mismatch'); return entries; }
export function guardWorkDirectory(work) {
  if (typeof work !== 'string' || work.length===0 || !path.isAbsolute(work)) throw new Error('--work must be an absolute directory under _tmp/reloc/m72-a4-work');
  const wr=path.resolve(work), base=path.resolve(WORK_ROOT);
  if (!(wr===base || wr.startsWith(base+path.sep))) throw new Error('--work must stay under _tmp/reloc/m72-a4-work');
  const canon=canonicalExisting(wr); const baseCanon=canonicalExisting(base);
  if (!(canon===baseCanon || canon.startsWith(baseCanon+path.sep))) throw new Error('--work realpath must stay under _tmp/reloc/m72-a4-work');
  return wr;
}
export function guardReportOut(reportOut, work) {
  const wr=path.resolve(work); const p=reportOut === undefined ? path.join(wr,'apply-report.json') : path.resolve(String(reportOut));
  if (!path.isAbsolute(String(reportOut ?? path.join(wr,'apply-report.json'))) || !(p===wr || p.startsWith(wr+path.sep))) throw new Error('--report-out must stay inside --work');
  if (p===path.resolve(LIVE_DB)) throw new Error('--report-out must not be the live database');
  return p;
}
export function writeApplyAudit(work, result, reportOut = undefined) {
  const wr=path.resolve(work); const out=guardReportOut(reportOut,wr); fs.mkdirSync(wr,{recursive:true});
  const files=journalPaths(wr); const existing=readAuditChain(wr);
  const alreadyHashes=new Set(existing.receipts.map((r)=>r.receiptHash));
  const receiptBaseHash=(r)=>{const base={...r};delete base.prevReceiptHash;delete base.receiptHash;return sha256Json(base);};
  const alreadyBases=new Set(existing.receipts.map((r)=>receiptBaseHash(r)));
  const incoming=Array.isArray(result.receipts)?result.receipts:[];
  const toAppend=[]; const normalized=[...incoming];
  for (const receipt of incoming) {
    if (receipt && typeof receipt.receiptHash==='string' && alreadyHashes.has(receipt.receiptHash)) continue;
    if (receipt && typeof receipt.receiptHash!=='string' && alreadyBases.has(receiptBaseHash(receipt))) continue;
    if (receipt && typeof receipt.receiptHash==='string') toAppend.push(receipt); else toAppend.push(receipt);
  }
  const added=appendReceipts(wr, toAppend).added;
  const latest=readAuditChain(wr);
  const finalReceiptHash=latest.finalReceiptHash;
  const report={ ...result, receipts:incoming, workDir:wr, audit:{receiptsPath:files.receipts, chainPath:files.chain, auditPath:files.audit, statePath:files.state, finalReceiptHash, count:latest.receipts.length} };
  fs.writeFileSync(out, JSON.stringify(report,null,2));
  return report;
}
export async function runCli(argv) { assertNoBatchFlags(argv); const [cmd,...rest]=argv; const opt={}; for(let i=0;i<rest.length;i++){ if(rest[i].startsWith('--')){ const k=rest[i].slice(2); const v=rest[i+1]&&!rest[i+1].startsWith('--')?rest[++i]:true; opt[k]=v; } } const out=(o)=>{process.stdout.write(JSON.stringify(o)+'\n');};
  if(cmd==='inventory') { if(!opt.db||!opt.out) throw new Error('inventory requires --db and --out'); const db=guardInventoryPath(opt.db); const cls=opt.classification?JSON.parse(fs.readFileSync(opt.classification,'utf8')):null; const ledger=inventoryFromDatabase(db,{classification:cls??null,preflight:opt.preflight?JSON.parse(fs.readFileSync(opt.preflight,'utf8')):undefined}); fs.writeFileSync(opt.out,JSON.stringify(ledger,null,2)); out({ok:ledger.source.mainDbUnchanged,readOnly:true,counts:ledger.counts,preflight:ledger.preflight.memoryOwner,out:opt.out}); return ledger.source.mainDbUnchanged?0:3; }
  if(cmd==='preflight'||cmd==='plan') { if(!opt.inventory||!opt.decisions) throw new Error(cmd+' requires --inventory and --decisions'); const inv=readInventoryFile(opt.inventory); const dec=parseDecisionLedger(fs.readFileSync(opt.decisions,'utf8')); const plan=planStockDecisions(inv,dec); out(plan); return plan.blocked>0?2:0; }
  if(cmd==='apply') { if(!opt.source||!opt.clone||!opt.inventory||!opt.decisions||!opt.work) throw new Error('apply requires --source --clone --inventory --decisions --work'); const source=guardApplySource(opt.source); const work=guardWorkDirectory(opt.work); const reportOut=guardReportOut(opt['report-out'],work); if(opt.resume&&!opt['run-id']) throw new Error('apply --resume requires --run-id'); if(opt.rollback&&!opt['run-id']) throw new Error('apply --rollback requires --run-id'); if(opt.resume&&opt.rollback) throw new Error('--resume and --rollback are mutually exclusive'); if(!opt.apply && !opt.resume && !opt.rollback) { const inv=readInventoryFile(opt.inventory); const plan=planStockDecisions(inv,parseDecisionLedger(fs.readFileSync(opt.decisions,'utf8'))); out({dryRun:true,workDir:work,plan}); return 0; } const inv=readInventoryFile(opt.inventory); const dec=parseDecisionLedger(fs.readFileSync(opt.decisions,'utf8')); const result=await applyStockDecisions({sourceDb:source,cloneDb:opt.clone,inventory:inv,decisions:dec,apply:true,workDir:work,runId:opt['run-id'],resume:opt.resume===true,rollback:opt.rollback===true}); const report=result.paused ? result : writeApplyAudit(work,result,reportOut); out({applied:Boolean(result.applied),alreadyApplied:Boolean(result.alreadyApplied),rolledBack:Boolean(result.rolledBack),paused:Boolean(result.paused),runId:result.runId??null,workDir:work,clone:opt.clone,receipts:Array.isArray(report.receipts)?report.receipts.length:0,sourceUnchanged:report.sourceUnchanged,autoActivated:report.autoActivated??0}); return result.paused?4:0; }
  throw new Error('unknown command: '+String(cmd)); }
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(.:)/, '$1').replaceAll('/', path.sep))) { runCli(process.argv.slice(2)).then((code)=>{ process.exitCode=code; }).catch((e)=>{ process.stderr.write((e.code? e.code+': ':'')+e.message+'\n'); process.exitCode=2; }); }
