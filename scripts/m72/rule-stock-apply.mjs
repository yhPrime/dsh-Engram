// M7.2a4b isolated apply with persistent journal, full rollback, resume and append-only audit chain.
// NEVER writes the real database and NEVER activates/confirms a rule.
// Approval only creates a @2 draft; confirm remains a separate human action in the rule review console.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import { createHash, randomUUID } from 'node:crypto';
import { createEngramRuntime } from '../../packages/adapters/dsh-engram/src/index.js';
import { ruleConfirmationDigest } from 'engram-contracts';
import { sha256File } from './rule-stock-inventory.mjs';
import { planStockDecisions, stockDerivedTier, latestDecisions } from './rule-stock-core.mjs';
import {
  STATE_SCHEMA, ZERO_HASH, chainReceipts, sha256Json, decisionDigest, inventoryDigest, fileSha256,
  loadApplyState, saveRunState, readAuditChain, appendAuditEvent, appendReceipts,
  backupClone, restoreBackup, removeSqliteSidecars, journalPaths,
} from './rule-stock-journal.mjs';
export { chainReceipts } from './rule-stock-journal.mjs';
export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WORK_ROOT = path.join(REPO, '_tmp', 'reloc', 'm72-a4-work');
export const LIVE_DB = path.resolve(os.homedir(), '.dsh', 'engram', 'engram.db');
function canonicalForNewPath(p) { let cur=path.resolve(p); const tail=[]; while (!fs.existsSync(cur)) { tail.unshift(path.basename(cur)); const parent=path.dirname(cur); if (parent===cur) break; cur=parent; } let realCur; try { realCur=fs.realpathSync.native(cur); } catch { realCur=cur; } return path.join(realCur, ...tail); }
function canonicalExisting(p) { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } }
function codeError(message, code) { const error = new Error(message); error.code = code; return error; }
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

function approveReceipt({ runId, item, d, old, draft, first }) {
  const confirmationDigest=ruleConfirmationDigest({typeId:draft.typeId,schemaVersion:draft.schemaVersion,data:draft.data});
  return { runId, n:item.n, status:'draft-created', oldId:d.nodeId, newId:draft.id, revision:draft.revision, state:draft.state, derivedTier:stockDerivedTier(d.recall), confirmationDigest, activated:false, confirmRequested:false, nextStep:'Review and confirm this draft separately in the rule review console. This script never activates a rule.', audit:{capture:{actor:first.actor,reason:first.reason,revision:draft.revision}} };
}
function retireReceipt({ runId, item, d, after, reason }) {
  return { runId, n:item.n, status:'retired', oldId:d.nodeId, state:after.state, revision:after.revision, written:true, audit:{retire:{actor:'ui:inbox',reason,revision:after.revision}} };
}
function tokenFor(runId, d) { return d.action==='retire' ? 'm72-a4:retire:'+runId+':'+d.n+':'+d.reason : 'm72-a4:approve:'+runId+':'+d.n; }
function recoverCommittedIntent(rt, runId, item, d, state) {
  const gp=rt.services.gamGraph; const token=tokenFor(runId,d);
  if (d.action==='retire') {
    const old=gp.getNode(d.nodeId); if (!old) throw new Error('stale original rule '+item.n);
    if (old.state==='retired') {
      const revisions=gp.listRevisions(old.id); const last=revisions.find((x)=>x.revision===old.revision);
      if (!last || last.actor!=='ui:inbox' || last.reason!==token) throw new Error('retire revision audit mismatch for n '+item.n);
      return retireReceipt({ runId, item, d, after:old, reason:token });
    }
    if (old.state==='draft' && old.revision===d.expectedRevision) return null;
    throw new Error('ambiguous retire state for n '+item.n);
  }
  if (d.action==='approve') {
    const rows=rt.services.sqliteStore.all('SELECT r.node_id AS id, r.revision AS revision, r.actor AS actor, r.reason AS reason FROM gam_node_revisions r WHERE r.reason = ? ORDER BY r.node_id, r.revision', token);
    const nodeIds=[...new Set(rows.map((r)=>r.id))];
    if (nodeIds.length===0) return null;
    if (nodeIds.length>1) throw new Error('ambiguous approved draft recovery for n '+item.n);
    const draft=gp.getNode(nodeIds[0]); if (!draft || draft.state!=='draft' || draft.schemaVersion!==2) throw new Error('recovered draft state invalid for n '+item.n);
    const first=gp.listRevisions(draft.id).find((x)=>x.revision===draft.revision) ?? gp.listRevisions(draft.id)[0];
    if (!first || first.actor!=='ui:inbox' || first.reason!==token) throw new Error('capture audit attribution missing for n '+item.n);
    return approveReceipt({ runId, item, d, old:null, draft, first });
  }
  throw new Error('unsupported action for recovery: '+d.action);
}

export async function applyStockDecisions({ sourceDb, cloneDb, inventory, decisions, apply = false, workDir = WORK_ROOT, runId = undefined, resume = false, rollback = false, pauseAfter = undefined, failAt = undefined }) {
  const plan = planStockDecisions(inventory, decisions);
  if (!apply) return { applied:false, dryRun:true, plan, receipts:[], sourceUnchanged: fs.existsSync(sourceDb) ? sha256File(sourceDb) === sha256File(sourceDb) : null };
  if (typeof sourceDb !== 'string' || !path.isAbsolute(sourceDb)) throw new Error('source must be an absolute path');
  if (typeof cloneDb !== 'string' || !path.isAbsolute(cloneDb)) throw new Error('source and clone must be absolute paths');
  const wr=path.resolve(workDir); const files=journalPaths(wr);
  const chain0=readAuditChain(wr);
  if (rollback) {
    if (typeof runId !== 'string' || runId.length===0) throw new Error('--rollback requires --run-id');
    const store=loadApplyState(wr); const st=store.runs[runId]; if (!st) throw new Error('unknown rollback runId: '+runId);
    if (st.status==='rolled-back') return { applied:false, rolledBack:true, alreadyRolledBack:true, runId, state:st };
    const b=restoreBackup(st.clonePath, st.backupPath, st.backupHash);
    const next={ ...st, status:'rolled-back', rolledBackAt:new Date().toISOString(), cloneHashAfter:b.cloneHashAfter };
    saveRunState(wr,next);
    appendAuditEvent(wr,{ runId, event:'run-rollback', reason:'explicit-rollback', cloneHashAfter:b.cloneHashAfter, backupHash:b.backupHash });
    return { applied:false, rolledBack:true, runId, cloneHashAfter:b.cloneHashAfter, sourceUnchanged:sha256File(sourceDb)===st.sourceHash };
  }
  if (plan.blocked > 0) {
    const blocked=plan.items.filter(x=>x.blocked).map(x=>x.n);
    const unavailable=plan.items.some((x)=>x.blocked && x.blockedReason==='memory-owner-verification-unavailable');
    const e=new Error(unavailable ? 'memory owner verification unavailable for '+blocked.join(',')+'; only defer is allowed' : 'memory owner blocked for '+blocked.join(',')+'; resolve owner verification before approve/retire');
    e.code=unavailable ? 'STOCK_MEMORY_OWNER_VERIFICATION_UNAVAILABLE' : 'STOCK_MEMORY_OWNER_BLOCKED'; throw e;
  }
  const sourceHash=sha256File(sourceDb); const invDigest=inventoryDigest(inventory); const decDigest=decisionDigest(decisions);
  const store0=loadApplyState(wr);
  let state; let resuming=false;
  if (resume) {
    if (typeof runId !== 'string' || runId.length===0) throw new Error('--resume requires --run-id');
    const existing=store0.runs[runId]; if (!existing) throw new Error('unknown resume runId: '+runId);
    if (existing.status==='committed') {
      const receipts=chain0.receipts.filter((r)=>r.runId===runId);
      return { applied:true, alreadyApplied:true, dryRun:false, noop:true, runId, plan, receipts, sourceUnchanged:sha256File(sourceDb)===sourceHash, cloneHashAfter:fs.existsSync(cloneDb)?sha256File(cloneDb):null, autoActivated:0, audit:{ receiptsPath:files.receipts, chainPath:files.chain, finalReceiptHash:chain0.finalReceiptHash, events:chain0.entries.filter((e)=>e.runId===runId).map((e)=>e.event) } };
    }
    if (existing.status==='rolled-back' || existing.status==='rolled-back-failed') throw new Error('run '+runId+' was rolled back; create a new run instead of resuming');
    if (path.resolve(existing.clonePath)!==path.resolve(cloneDb)) throw new Error('resume clone path mismatch');
    if (existing.sourceHash!==sourceHash) throw new Error('resume source hash mismatch');
    if (existing.inventoryDigest!==invDigest) throw new Error('resume inventory digest mismatch');
    if (existing.decisionDigest!==decDigest) throw new Error('resume decision digest mismatch');
    if (!fs.existsSync(cloneDb)) throw new Error('resume clone missing');
    if (!fs.existsSync(existing.backupPath)) throw new Error('resume backup missing');
    if (fileSha256(existing.backupPath)!==existing.backupHash) throw new Error('resume backup hash mismatch');
    state={ ...existing }; resuming=true;
    appendAuditEvent(wr,{ runId, event:'run-resume', statusBefore:existing.status, decisionDigest:decDigest });
    state.status='applying'; saveRunState(wr,state);
  } else {
    if (typeof runId==='string' && store0.runs[runId]) throw new Error('runId already exists: '+runId);
    const chosenRunId=typeof runId==='string' && runId.length>0 ? runId : 'a4b-'+randomUUID();
    const made=makeClone(sourceDb, cloneDb, wr);
    const backup=backupClone(wr, chosenRunId, made.clone);
    runId=chosenRunId;
    state={ schema:STATE_SCHEMA, runId, status:'prepared', sourceHash, clonePath:made.clone, cloneHashBefore:made.cloneHash, backupPath:backup.backupPath, backupHash:backup.backupHash, inventoryDigest:invDigest, decisionDigest:decDigest, planHash:sha256Json(plan.items), workDir:wr, startedAt:new Date().toISOString(), items:{}, receiptsAppended:false };
    saveRunState(wr,state);
    appendAuditEvent(wr,{ runId, event:'run-start', sourceHash, cloneHashBefore:made.cloneHash, backupHash:backup.backupHash, decisionDigest:decDigest, inventoryDigest:invDigest });
    state.status='applying'; saveRunState(wr,state);
  }
  const byN=latestDecisions(decisions);
  let rt=null; let failure=null; let paused=false; let processedActions=0;
  try {
    rt=await createEngramRuntime({ dataRoot:path.dirname(cloneDb) });
    const gp=rt.services.gamGraph; const rp=rt.services.rulePack;
    for (const item of plan.items) {
      if (!item.action || item.status==='deferred') continue;
      const d=byN.get(item.n);
      const prior=state.items[item.n];
      if (prior && prior.status==='done') continue;
      const token=tokenFor(runId,d);
      if (prior && prior.status==='intent' && resuming) {
        const recovered=recoverCommittedIntent(rt, runId, item, d, state);
        if (recovered !== null) {
          state.items[item.n]={ status:'done', action:d.action, token, decisionHash:sha256Json(d), receipt:recovered, doneAt:new Date().toISOString() };
          saveRunState(wr,state);
          appendAuditEvent(wr,{ runId, event:'item-done', n:item.n, action:d.action, recovered:true, receiptHash:sha256Json(recovered) });
          processedActions+=1; continue;
        }
      }
      state.items[item.n]={ status:'intent', action:d.action, token, decisionHash:sha256Json(d), intentAt:new Date().toISOString() };
      saveRunState(wr,state);
      appendAuditEvent(wr,{ runId, event:'item-intent', n:item.n, action:d.action, token });
      if (d.action==='retire') {
        const old=gp.getNode(d.nodeId);
        if (!old || old.state!=='draft' || old.schemaVersion!==1 || old.revision!==d.expectedRevision) throw new Error('stale original rule '+item.n);
        rp.retire({nodeId:d.nodeId,expectedRevision:d.expectedRevision,reason:token,actor:'ui:inbox'});
        const after=gp.getNode(d.nodeId); if (after.state!=='retired') throw new Error('retire not reflected');
        const receipt=retireReceipt({ runId, item, d, after, reason:token });
        state.items[item.n]={ status:'done', action:d.action, token, decisionHash:sha256Json(d), receipt, doneAt:new Date().toISOString() };
        saveRunState(wr,state);
        appendAuditEvent(wr,{ runId, event:'item-done', n:item.n, action:'retire', oldId:d.nodeId, state:after.state, revision:after.revision, receiptHash:sha256Json(receipt), audit:{actor:'ui:inbox',reason:token} });
      } else if (d.action==='approve') {
        const old=gp.getNode(d.nodeId);
        if (!old || old.state!=='draft' || old.schemaVersion!==1 || old.revision!==d.expectedRevision) throw new Error('stale original rule '+item.n);
        const data={title:old.data.title,text:old.data.text,...(old.data.scope?{scope:old.data.scope}:{}),...(old.data.environment?{environment:old.data.environment}:{}),...(old.data.conditional!==undefined?{conditional:old.data.conditional}:{}),...(old.data.validFrom?{validFrom:old.data.validFrom}:{}),...(old.data.validUntil?{validUntil:old.data.validUntil}:{}),recall:{positions:[...d.recall.positions],text:d.recall.text},allowDuplicateDraft:true};
        const captureContext={actor:'ui:inbox',reason:token};
        const draft=rp.capture(data,captureContext);
        if(draft.state!=='draft'||draft.schemaVersion!==2) throw new Error('new rule is not @2 draft');
        const first=gp.listRevisions(draft.id).find(x=>x.revision===draft.revision) ?? gp.listRevisions(draft.id)[0];
        if(!first || first.actor!==captureContext.actor || first.reason!==captureContext.reason) throw new Error('capture audit attribution missing');
        const receipt=approveReceipt({ runId, item, d, old, draft, first });
        state.items[item.n]={ status:'done', action:d.action, token, decisionHash:sha256Json(d), receipt, doneAt:new Date().toISOString() };
        saveRunState(wr,state);
        appendAuditEvent(wr,{ runId, event:'item-done', n:item.n, action:'approve', oldId:d.nodeId, newId:draft.id, revision:draft.revision, state:draft.state, receiptHash:sha256Json(receipt), audit:{actor:first.actor,reason:first.reason} });
      } else throw new Error('unsupported apply action: '+d.action);
      processedActions+=1;
      if (Number.isSafeInteger(failAt) && failAt===processedActions) throw new Error('injected apply failure after item '+item.n);
      if (Number.isSafeInteger(pauseAfter) && pauseAfter===processedActions) { paused=true; break; }
    }
  } catch (error) { failure=error; }
  if (rt) { try { await rt.dispose(); } catch {} rt=null; }
  if (paused) {
    state.status='paused'; state.pausedAt=new Date().toISOString(); state.updatedAt=state.pausedAt; saveRunState(wr,state);
    appendAuditEvent(wr,{ runId, event:'run-pause', processedActions });
    return { applied:false, paused:true, dryRun:false, runId, plan, receipts:[], sourceUnchanged:sha256File(sourceDb)===sourceHash, autoActivated:0 };
  }
  if (failure) {
    try {
      const restored=restoreBackup(state.clonePath, state.backupPath, state.backupHash);
      if (sha256File(sourceDb)!==sourceHash) throw codeError('source changed during isolated apply','STOCK_SOURCE_CHANGED');
      const next={ ...state, status:'rolled-back', rolledBackAt:new Date().toISOString(), error: failure && failure.message ? String(failure.message) : String(failure), cloneHashAfter:restored.cloneHashAfter };
      saveRunState(wr,next);
      appendAuditEvent(wr,{ runId, event:'run-rollback', reason:'apply-failed', error: failure && failure.message ? String(failure.message) : String(failure), cloneHashAfter:restored.cloneHashAfter, backupHash:restored.backupHash });
      throw failure;
    } catch (rollbackError) {
      if (rollbackError===failure) throw failure;
      const next={ ...state, status:'rolled-back-failed', rolledBackAt:new Date().toISOString(), error: failure && failure.message ? String(failure.message) : String(failure), rollbackError: rollbackError && rollbackError.message ? String(rollbackError.message) : String(rollbackError) };
      try { saveRunState(wr,next); appendAuditEvent(wr,{ runId, event:'rollback-failed', error:next.error, rollbackError:next.rollbackError }); } catch {}
      throw codeError('rollback failed: '+next.rollbackError, 'STOCK_ROLLBACK_FAILED');
    }
  }
  const receipts=[];
  for (const item of plan.items) {
    const done=state.items[item.n];
    if (done && done.status==='done') receipts.push(done.receipt);
    else if (!item.action || item.status==='deferred') receipts.push({ runId, n:item.n, status:'deferred', written:false });
  }
  state.status='committing'; saveRunState(wr,state);
  const appended=appendReceipts(wr, receipts);
  appendAuditEvent(wr,{ runId, event:'run-commit', receiptCount:receipts.length, finalReceiptHash:appended.head.finalReceiptHash, processedActions });
  if (sha256File(sourceDb)!==sourceHash) throw codeError('source changed during isolated apply','STOCK_SOURCE_CHANGED');
  const cloneHashAfter=sha256File(cloneDb);
  const next={ ...state, status:'committed', committedAt:new Date().toISOString(), receiptsAppended:true, finalReceiptHash:appended.head.finalReceiptHash };
  saveRunState(wr,next);
  return { applied:true, dryRun:false, runId, plan, receipts:appended.added, sourceHash, sourceHashAfter: sha256File(sourceDb), cloneHashAfter, sourceUnchanged: true, autoActivated:0 };
}
