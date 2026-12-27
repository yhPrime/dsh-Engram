// M7.2a4 isolated apply. NEVER writes the real database and NEVER activates/confirms a rule.
// Approval only creates a @2 draft. A user must confirm it separately in the rule review console.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import { createHash } from 'node:crypto';
import { createEngramRuntime } from '../../packages/adapters/dsh-engram/src/index.js';
import { ruleConfirmationDigest } from 'engram-contracts';
import { sha256File } from './rule-stock-inventory.mjs'; import { planStockDecisions, stockDerivedTier } from './rule-stock-core.mjs';
export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WORK_ROOT = path.join(REPO, '_tmp', 'reloc', 'm72-a4-work');
export const LIVE_DB = path.resolve(os.homedir(), '.dsh', 'engram', 'engram.db');
function canonicalForNewPath(p) { let cur=path.resolve(p); const tail=[]; while (!fs.existsSync(cur)) { tail.unshift(path.basename(cur)); const parent=path.dirname(cur); if (parent===cur) break; cur=parent; } let realCur; try { realCur=fs.realpathSync.native(cur); } catch { realCur=cur; } return path.join(realCur, ...tail); }
function canonicalExisting(p) { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } }
export function assertIsolatedPaths(source, clone, workDir = WORK_ROOT) {
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('source must be an absolute path');
  const s=path.resolve(source), base=path.resolve(WORK_ROOT), realLive=canonicalExisting(LIVE_DB), srcReal=canonicalExisting(s);
  if (s===path.resolve(LIVE_DB) || srcReal===realLive) throw new Error('source must not be the live database');
  if (typeof clone !== 'string' || !path.isAbsolute(clone)) throw new Error('source and clone must be absolute paths');
  const c=path.resolve(clone);
  if (s===c) throw new Error('clone must differ from source');
  const wr=path.resolve(workDir ?? base); const canonBase=canonicalForNewPath(base); const canonWr=canonicalForNewPath(wr); const canonC=canonicalForNewPath(c);
  const inDir=(child,parent)=>child===parent || child.startsWith(parent+path.sep);
  if (!inDir(wr,base) || !inDir(canonWr,canonBase)) throw new Error('work directory must stay under _tmp/reloc/m72-a4-work (canonical paths)');
  if (!inDir(canonC,canonWr)) throw new Error('clone must be under the explicit work directory (realpath/junction guarded)');
  if (path.basename(c)!=='engram.db') throw new Error('clone must be engram.db inside work dir');
  if (canonC===realLive || canonC===srcReal) throw new Error('clone canonical path equals source or live database');
  if (fs.existsSync(c)) throw new Error('clone already exists: '+c);
  return { s,c,workDir:wr,canonicalSource:srcReal,canonicalClone:canonC };
}
export function makeClone(source, clone, workDir = WORK_ROOT) { const g=assertIsolatedPaths(source,clone,workDir); const before=sha256File(g.s); fs.mkdirSync(path.dirname(g.c),{recursive:true}); assertIsolatedPaths(source,clone,workDir); fs.copyFileSync(g.s,g.c,fs.constants.COPYFILE_EXCL); if(fs.lstatSync(g.c).isSymbolicLink()) throw new Error('clone must be a regular file'); if(sha256File(g.c)!==before) throw new Error('clone hash differs'); return { clone:g.c, sourceHash:before, cloneHash:sha256File(g.c) }; }
export function chainReceipts(receipts) { let prev='0'.repeat(64); return receipts.map((receipt)=>{ const hash=createHash('sha256').update(JSON.stringify({ prevReceiptHash:prev, receipt }),'utf8').digest('hex'); const out={ ...receipt, prevReceiptHash:prev, receiptHash:hash }; prev=hash; return out; }); }
export async function applyStockDecisions({ sourceDb, cloneDb, inventory, decisions, apply = false, workDir = WORK_ROOT }) {
  const plan = planStockDecisions(inventory, decisions);
  if (!apply) return { applied:false, dryRun:true, plan, receipts:[], sourceUnchanged: fs.existsSync(sourceDb) ? sha256File(sourceDb) === sha256File(sourceDb) : null };
  if (plan.blocked > 0) { const blocked=plan.items.filter(x=>x.blocked).map(x=>x.n); const e=new Error('memory owner verification unavailable for '+blocked.join(',')+'; only defer is allowed'); e.code='STOCK_MEMORY_OWNER_VERIFICATION_UNAVAILABLE'; throw e; }
  const sourceHash=sha256File(sourceDb); const made=makeClone(sourceDb, cloneDb, workDir);
  if (!fs.existsSync(cloneDb)) throw new Error('clone missing');
  const rt=await createEngramRuntime({dataRoot:path.dirname(cloneDb)});
  const receipts=[];
  try {
    const byN=new Map(decisions.slice(1).map(d=>[d.n,d]));
    for (const item of plan.items) {
      if (!item.action || item.status==='deferred') { receipts.push({n:item.n,status:'deferred',written:false}); continue; }
      const d=byN.get(item.n); const gp=rt.services.gamGraph; const rp=rt.services.rulePack; const old=gp.getNode(d.nodeId);
      if (!old || old.state!=='draft' || old.schemaVersion!==1 || old.revision!==d.expectedRevision) throw new Error('stale original rule '+item.n);
      if (d.action==='retire') { const out=rp.retire({nodeId:d.nodeId,expectedRevision:d.expectedRevision,reason:'m72-a4:retire:'+d.reason,actor:'ui:inbox'}); const after=gp.getNode(d.nodeId); if(after.state!=='retired') throw new Error('retire not reflected'); receipts.push({n:item.n,status:'retired',oldId:d.nodeId,state:after.state,revision:after.revision}); continue; }
      if (d.action==='approve') {
        const data={title:old.data.title,text:old.data.text,...(old.data.scope?{scope:old.data.scope}:{}),...(old.data.environment?{environment:old.data.environment}:{}),...(old.data.conditional!==undefined?{conditional:old.data.conditional}:{}),...(old.data.validFrom?{validFrom:old.data.validFrom}:{}),...(old.data.validUntil?{validUntil:old.data.validUntil}:{}),recall:{positions:[...d.recall.positions],text:d.recall.text},allowDuplicateDraft:true};
        const captureContext={actor:'ui:inbox',reason:'m72-a4:approve:'+item.n};
        const draft=rp.capture(data,captureContext);
        if(draft.state!=='draft'||draft.schemaVersion!==2) throw new Error('new rule is not @2 draft');
        const first=gp.listRevisions(draft.id).find(x=>x.revision===draft.revision) ?? gp.listRevisions(draft.id)[0];
        if(!first || first.actor!==captureContext.actor || first.reason!==captureContext.reason) throw new Error('capture audit attribution missing');
        const confirmationDigest=ruleConfirmationDigest({typeId:draft.typeId,schemaVersion:draft.schemaVersion,data:draft.data});
        receipts.push({n:item.n,status:'draft-created',oldId:d.nodeId,newId:draft.id,revision:draft.revision,state:draft.state,derivedTier:stockDerivedTier(d.recall),confirmationDigest,activated:false,confirmRequested:d.confirm===true,nextStep:'Review and confirm this draft separately in the rule review console. This script never activates a rule.',audit:{capture:{actor:first.actor,reason:first.reason,revision:draft.revision}}});
      }
    }
  } finally { try { await rt.dispose(); } catch {} }
  if (sha256File(cloneDb)===sourceHash) throw new Error('clone unchanged after apply');
  if (sha256File(sourceDb)!==sourceHash) throw new Error('source changed during isolated apply');
  const chained=chainReceipts(receipts);
  return { applied:true, dryRun:false, plan, receipts:chained, sourceHash, sourceHashAfter: sha256File(sourceDb), cloneHashAfter: sha256File(cloneDb), sourceUnchanged: true, autoActivated:0 };
}
