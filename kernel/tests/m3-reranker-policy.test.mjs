import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RERANK_POLICY_VERSION, RERANK_POLICY_CODES, RerankerPolicyError, rawLogitToProbability, validateRerankPolicy, applyRerankerPolicy } from '../continuity/relevance-reranker-policy.js';
const MODEL='embeddinggemma-300m|q8-mean-5090578d9565|768';
const base={schemaVersion:1,policyVersion:RERANK_POLICY_VERSION,profileId:'fixture-policy',modelKey:MODEL,scoreSpace:'raw-logit',maxSelected:1,floorLogit:-5,minMargin:1};
const cand=(itemId,rawLogit,denseCosine=0.7)=>({itemId,rawLogit,denseCosine});
test('RRP-01 raw logits are never treated as probabilities; sigmoid helper is explicit',()=>{
  // 0.99 is a perfectly ordinary raw logit slightly above zero, NOT a confidence of 99%.
  assert.equal(rawLogitToProbability(0),0.5); assert.equal(rawLogitToProbability(0.99).toFixed(4),'0.7291'); assert.equal(rawLogitToProbability(-5).toFixed(4),'0.0067'); assert.equal(rawLogitToProbability(6.5).toFixed(4),'0.9985'); assert.equal(rawLogitToProbability(NaN),null);
  const r=applyRerankerPolicy([cand('a',0.99),cand('b',-9)],{...base,floorLogit:1.0},{modelKey:MODEL,rerankStatus:'ok'});
  assert.deepEqual(r.selectedIds,[]); assert.equal(r.ranking[0].rawLogit,0.99); assert.equal(r.ranking[0].probability.toFixed(4),'0.7291'); assert.equal(r.decisions.find(d=>d.itemId==='a').reason,'below-floor-logit');
  // A relevant answer may have a negative raw logit; a sigmoid>.5 shortcut would wrongly reject it.
  const neg=applyRerankerPolicy([cand('related',-4.22),cand('other',-10.7)],{...base,floorLogit:-5,minMargin:1},{modelKey:MODEL}); assert.deepEqual(neg.selectedIds,['related']); assert.ok(neg.ranking[0].probability<0.5);
});
test('RRP-08 validated policy is accepted by applyRerankerPolicy without changing decisions',()=>{
  const normalized=validateRerankPolicy(base); assert.equal(normalized.secondFloorLogit,null); assert.equal(normalized.secondMinMargin,null);
  const input=[cand('a',3),cand('b',1)]; const raw=applyRerankerPolicy(input,base,{modelKey:MODEL}); const again=applyRerankerPolicy(input,normalized,{modelKey:MODEL});
  assert.deepEqual(again.selectedIds,raw.selectedIds); assert.deepEqual(again.selectedIds,['a']); assert.deepEqual(again.decisions,raw.decisions);
  assert.throws(()=>validateRerankPolicy({...base,secondFloorLogit:-3}),e=>e.code===RERANK_POLICY_CODES.INVALID_PROFILE);
});
test('RRP-02 maxSelected=1 picks only clear top; margin and floor boundaries inclusive',()=>{
  const a=applyRerankerPolicy([cand('b',2),cand('a',4),cand('c',-1)],base,{modelKey:MODEL}); assert.deepEqual(a.selectedIds,['a']); assert.deepEqual(a.ranking.map(x=>x.itemId),['a','b','c']); assert.equal(a.decisions.find(d=>d.itemId==='b').reason,'max-selected-reached'); assert.equal(a.decisions.find(d=>d.itemId==='a').marginToNext,2);
  const tie=applyRerankerPolicy([cand('z',4),cand('a',3.2)],base,{modelKey:MODEL}); assert.deepEqual(tie.selectedIds,[]); assert.equal(tie.decisions.find(d=>d.rank===1).reason,'ambiguous-margin');
  const boundary=applyRerankerPolicy([cand('a',-4),cand('b',-5)],base,{modelKey:MODEL}); assert.deepEqual(boundary.selectedIds,['a']);
  const only=applyRerankerPolicy([cand('solo',-4.9)],base,{modelKey:MODEL}); assert.deepEqual(only.selectedIds,['solo']); assert.equal(only.decisions[0].marginToNext,null);
  const below=applyRerankerPolicy([cand('solo',-5.0001)],base,{modelKey:MODEL}); assert.deepEqual(below.selectedIds,[]);
});
test('RRP-03 maxSelected=2 second slot needs its own floor and adjacent margin',()=>{
  const p={...base,maxSelected:2,floorLogit:-5,minMargin:2,secondFloorLogit:3,secondMinMargin:1.5};
  const ok=applyRerankerPolicy([cand('a',7),cand('b',4),cand('c',1),cand('d',0)],p,{modelKey:MODEL}); assert.deepEqual(ok.selectedIds,['a','b']); assert.equal(ok.decisions.find(d=>d.itemId==='c').reason,'max-selected-reached');
  const low=applyRerankerPolicy([cand('a',7),cand('b',2.9),cand('c',0)],p,{modelKey:MODEL}); assert.deepEqual(low.selectedIds,['a']); assert.equal(low.decisions.find(d=>d.itemId==='b').reason,'below-second-floor');
  const amb=applyRerankerPolicy([cand('a',7),cand('b',4),cand('c',3)],p,{modelKey:MODEL}); assert.deepEqual(amb.selectedIds,['a']); assert.equal(amb.decisions.find(d=>d.itemId==='b').reason,'second-ambiguous-margin');
  const two=applyRerankerPolicy([cand('a',7),cand('b',4)],p,{modelKey:MODEL}); assert.deepEqual(two.selectedIds,['a','b']);
  assert.throws(()=>validateRerankPolicy({...base,maxSelected:2}),e=>e instanceof RerankerPolicyError&&e.code===RERANK_POLICY_CODES.INVALID_PROFILE);
  assert.throws(()=>validateRerankPolicy({...base,secondFloorLogit:2,secondMinMargin:1}),/second-slot/);
});
test('RRP-04 optional dense floor is explicit and fail-closed',()=>{
  const p={...base,minDenseCosine:0.6}; const r=applyRerankerPolicy([cand('a',6,0.4),cand('b',5,0.7)],p,{modelKey:MODEL}); assert.deepEqual(r.selectedIds,['b']); assert.equal(r.decisions.find(d=>d.itemId==='a').reason,'below-dense-floor'); const m=applyRerankerPolicy([cand('a',6,null),cand('b',5,0.7)],p,{modelKey:MODEL}); assert.equal(m.decisions.find(d=>d.itemId==='a').reason,'dense-cosine-missing'); assert.equal(validateRerankPolicy(base).minDenseCosine,null);
});
test('RRP-05 unavailable/degraded reranker never falls back to raw/dense/lexical injection',()=>{
  for(const status of ['degraded','unavailable','timeout','error']){const r=applyRerankerPolicy([cand('a',9,0.99)],base,{modelKey:MODEL,rerankStatus:status});assert.deepEqual(r.selectedIds,[]);assert.equal(r.context.trust,'untrusted');assert.equal(r.context.reason,'reranker-not-ok');assert.ok(r.decisions.every(d=>d.reason==='reranker-not-ok'));}
  const noKey=applyRerankerPolicy([cand('a',9)],base); assert.deepEqual(noKey.selectedIds,[]); assert.equal(noKey.decisions[0].reason,'reranker-model-key-missing');
  const mismatch=applyRerankerPolicy([cand('a',9)],base,{modelKey:'other-model'}); assert.deepEqual(mismatch.selectedIds,[]); assert.equal(mismatch.decisions[0].reason,'reranker-model-mismatch'); assert.equal(mismatch.context.trust,'untrusted');
});
test('RRP-06 missing raw score abstains; non-finite raw value is rejected loudly',()=>{
  const r=applyRerankerPolicy([{itemId:'missing',rawLogit:null,denseCosine:0.99},{itemId:'good',rawLogit:3,denseCosine:0.1}],base,{modelKey:MODEL,rerankStatus:'ok'}); assert.deepEqual(r.selectedIds,['good']); assert.equal(r.decisions.find(d=>d.itemId==='missing').reason,'raw-logit-missing'); assert.equal(r.diagnostics.rejectedCount,1);
  assert.throws(()=>applyRerankerPolicy([{itemId:'nan',rawLogit:NaN}],base,{modelKey:MODEL}),e=>e.code===RERANK_POLICY_CODES.INVALID_CANDIDATES);
  const empty=applyRerankerPolicy([],base,{modelKey:MODEL}); assert.deepEqual(empty.selectedIds,[]); assert.equal(empty.diagnostics.candidateCount,0);
});
test('RRP-07 malformed profile/candidates/options raise typed errors and inputs are not mutated',()=>{
  for(const bad of [null,{}, {...base,policyVersion:'v9'},{...base,modelKey:''},{...base,scoreSpace:'probability'},{...base,maxSelected:3},{...base,floorLogit:Infinity},{...base,minMargin:-1},{...base,minDenseCosine:2},{...base,extra:1}]) assert.throws(()=>validateRerankPolicy(bad),e=>e instanceof RerankerPolicyError&&e.code===RERANK_POLICY_CODES.INVALID_PROFILE);
  for(const bad of [null,{},[null],[{itemId:''}],[{itemId:'a',rawLogit:'2'}],[{itemId:'a',rawLogit:2,denseCosine:2}],[{itemId:'a',rawLogit:2},{itemId:'a',rawLogit:3}]]) assert.throws(()=>applyRerankerPolicy(bad,base,{modelKey:MODEL}),e=>e instanceof RerankerPolicyError&&e.code===RERANK_POLICY_CODES.INVALID_CANDIDATES);
  assert.throws(()=>applyRerankerPolicy([],base,null),e=>e.code===RERANK_POLICY_CODES.INVALID_OPTIONS); assert.throws(()=>applyRerankerPolicy([],base,{rerankStatus:5}),e=>e.code===RERANK_POLICY_CODES.INVALID_OPTIONS);
  const input=[cand('b',2),cand('a',5)]; const snap=JSON.stringify(input); const profileSnap=JSON.stringify(base); const r=applyRerankerPolicy(input,base,{modelKey:MODEL}); assert.equal(JSON.stringify(input),snap);assert.equal(JSON.stringify(base),profileSnap); assert.notEqual(r.decisions,input); r.selectedIds.push('x'); assert.deepEqual(applyRerankerPolicy(input,base,{modelKey:MODEL}).selectedIds,['a']); assert.doesNotThrow(()=>JSON.stringify(r));
});
