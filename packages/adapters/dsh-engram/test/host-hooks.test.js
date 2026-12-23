import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreStepHandler, lastUserMessage, textOfContent, DISCLOSURE_SOURCE_KIND } from '../host-hooks.js';

function user(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function factory(calls) { return (input) => { calls.push(input); return { id: 'injected-' + calls.length, ...input }; }; }
function adapterWith(result) { const calls = []; return { calls, propose(q) { calls.push(q); if (result instanceof Error) throw result; return typeof result === 'function' ? result(q) : result; } }; }

test('T0, missing user, reject and non-user sources leave the decision untouched without proposing', async () => {
  let proposed = 0; const adapter = { propose() { proposed += 1; return { injected: true, messages: [{ content: 'x' }] }; } };
  const h = createPreStepHandler({ getAdapter: async () => adapter, createUserMessage: factory([]) });
  const base = { kind: 'continue', messages: [], extraField: 1 }; let nextCalled = false;
  const out = await h({ agent: {}, messages: [] }, async () => { nextCalled = true; return base; });
  assert.equal(out, base); assert.equal(nextCalled, true);
  const reject = { kind: 'reject', reason: 'stop' }; const a2 = await h({ agent: {}, messages: [user('u1', 'q')] }, async () => reject); assert.equal(a2, reject);
  const assistant = { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'q' }] };
  const a3 = await h({ agent: {}, messages: [assistant] }, async () => base); assert.equal(a3, base);
  const empty = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '   ' }] };
  const a4 = await h({ agent: {}, messages: [empty] }, async () => base); assert.equal(a4, base);
  assert.equal(proposed, 0);
});

test('T1 appends one source message per proposal message while preserving the next decision fields', async () => {
  const adapter = adapterWith({ injected: true, messages: [{ role: 'user', channel: 'source', content: 'fixed source text' }, { content: 'second' }] });
  const made = []; const messages = [user('u1', '  query text  ')]; const decision = { kind: 'continue', messages: [...messages], startsRequestSeries: true };
  const h = createPreStepHandler({ getAdapter: async () => adapter, createUserMessage: factory(made) });
  const out = await h({ agent: { id: 'a' }, messages }, async () => decision);
  assert.notEqual(out, decision); assert.equal(out.startsRequestSeries, true); assert.equal(out.messages.length, 3); assert.equal(out.messages[0], messages[0]); assert.deepEqual(adapter.calls, ['query text']);
  assert.equal(made.length, 2); assert.deepEqual(made[0], { content: [{ type: 'text', text: 'fixed source text' }], source: { kind: DISCLOSURE_SOURCE_KIND, form: 'notice', summary: 'Engram disclosure references' } });
  assert.equal(made[1].content[0].text, 'second'); assert.equal(out.messages[1].id, 'injected-1'); assert.equal(out.messages[2].id, 'injected-2'); assert.equal(decision.messages.length, 1);
});

test('same last user message is proposed at most once per agent; a new user message is proposed again', async () => {
  const adapter = adapterWith({ injected: true, messages: [{ content: 'hit' }] }); const h = createPreStepHandler({ getAdapter: async () => adapter, createUserMessage: factory([]) });
  const agent = {}; const m1 = user('u1', 'one'); const m2 = user('u2', 'two'); const decision = (m) => ({ kind: 'continue', messages: [m] });
  assert.equal((await h({ agent, messages: [m1] }, async () => decision(m1))).messages.length, 2);
  const secondDecision = decision(m1); const second = await h({ agent, messages: [m1] }, async () => secondDecision);
  assert.equal(second, secondDecision); assert.equal(second.messages.length, 1);
  await h({ agent, messages: [m2] }, async () => decision(m2)); assert.deepEqual(adapter.calls, ['one', 'two']);
});

test('propose errors and unavailable runtime are swallowed without changing the decision; normal proposal errors do not escape', async () => {
  const logs = []; const logger = { warn: (...args) => logs.push(args) }; const err = new Error('boom'); const bad = adapterWith(err);
  const h = createPreStepHandler({ getAdapter: async () => bad, createUserMessage: factory([]), logger });
  const decision = { kind: 'continue', messages: [user('u1','x')] }; const out = await h({ agent: {}, messages: decision.messages }, async () => decision);
  assert.equal(out, decision); assert.equal(bad.calls.length, 1); assert.equal(logs.length, 1); assert.equal(logs[0][1], err);
  const h2 = createPreStepHandler({ getAdapter: async () => null, createUserMessage: factory([]) }); const d2 = { kind: 'continue', messages: decision.messages };
  assert.equal(await h2({ messages: decision.messages }, async () => d2), d2);
});

test('failed readiness, propose errors and T0 do not poison retries for the same user message', async () => {
  const msg = user('retry', 'retry query'); let ready = false; const adapter = adapterWith({ injected: true, messages: [{ content: 'hit after retry' }] }); let mode = 'error';
  let flakyCalls = 0; const flaky = { propose(q) { flakyCalls += 1; if (mode === 'error') { mode = 'ok'; throw new Error('transient'); } return adapter.propose(q); } };
  const h = createPreStepHandler({ getAdapter: async () => (ready ? flaky : null), createUserMessage: factory([]), logger: { warn() {} } });
  const d = () => ({ kind: 'continue', messages: [msg] }); const agent = {};
  assert.equal((await h({ agent, messages: [msg] }, async () => d())).messages.length, 1, 'runtime not ready -> no injection');
  ready = true;
  assert.equal((await h({ agent, messages: [msg] }, async () => d())).messages.length, 1, 'propose error -> no injection, not marked');
  assert.equal(flakyCalls, 1, 'retry after error did call propose'); assert.equal(adapter.calls.length, 0);
  assert.equal((await h({ agent, messages: [msg] }, async () => d())).messages.length, 2, 'successful retry injects');
  assert.equal((await h({ agent, messages: [msg] }, async () => d())).messages.length, 1, 'after success deduped');
  const t0Msg = user('t0retry', 't0 query'); let t0 = true; const toggle = { propose() { return t0 ? { injected: false, messages: [] } : { injected: true, messages: [{ content: 'now hit' }] }; } };
  const h2 = createPreStepHandler({ getAdapter: async () => toggle, createUserMessage: factory([]) });
  assert.equal((await h2({ agent: {}, messages: [t0Msg] }, async () => ({ kind: 'continue', messages: [t0Msg] }))).messages.length, 1);
  t0 = false; assert.equal((await h2({ agent: {}, messages: [t0Msg] }, async () => ({ kind: 'continue', messages: [t0Msg] }))).messages.length, 2, 'T0 did not poison same-message retry');
});

test('text extraction only joins text blocks and lastUserMessage ignores empty strings and injection sources', () => {

  assert.equal(textOfContent('a'), 'a'); assert.equal(textOfContent([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb'); assert.equal(textOfContent(null), '');
  const injected = { role: 'user', source: { kind: 'engram-disclosure' }, content: [{ type: 'text', text: 'auto' }] };
  const real = user('u', 'question'); assert.equal(lastUserMessage([real, injected]), real); assert.equal(lastUserMessage([injected]), undefined);
});

import { createDshSessionCompletionSource } from '../host-hooks.js';

test('DSH session completion source only emits completed turn/end batches and cursors once', () => {
  const source=createDshSessionCompletionSource();
  assert.equal(source.observe({id:'s1',events:[]},{type:'turn/start',seq:1}),false);
  const session={id:'s1',events:[{type:'user/message',seq:1,time:'t1',data:{content:[{type:'text',text:'hello'}],source:{kind:'user'}}},{type:'turn/end',seq:2,time:'t2'}]};
  assert.equal(source.observe(session,{type:'turn/end',seq:2,time:'t2'}),true);
  assert.equal(source.observe(session,{type:'turn/end',seq:2,time:'t2'}),false);
  const list=source.listCompleted({after:null,limit:10}); assert.equal(list.length,1); assert.equal(list[0].completed,true); assert.equal(list[0].id,'s1:2'); assert.equal(list[0].events.length,1);
  assert.equal(list[0].events[0].seq,1); assert.equal(list[0].events[0].type,'user/message'); assert.equal(list[0].events[0].time,'t1'); assert.equal(list[0].events[0].data.content[0].text,'hello');
  assert.deepEqual(source.listCompleted({after:list[0].cursor,limit:10}),[]);
});

test('default sleep extractor prompt filters injected messages and parses strict JSON', async () => {
  const { buildSleepExtractionPrompt, parseSleepExtractionResponse, createDshLlmSleepExtractor } = await import('../host-hooks.js');
  const batch={events:[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'Please remember my dog is called Biscuit.'}]}},{type:'assistant/message',data:{message:{content:[{type:'text',text:'Noted.'}]}}},{type:'user/message',data:{source:{kind:'engram-disclosure'},content:[{type:'text',text:'v1.secret'}]}},{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'<relevant-memories>noise</relevant-memories>'}]}}]};
  const prompt=buildSleepExtractionPrompt(batch); assert.ok(prompt.includes('Biscuit')); assert.ok(prompt.includes('durable user preferences')); assert.equal(prompt.includes('v1.secret'),false); assert.equal(prompt.includes('noise'),false);
  assert.equal(parseSleepExtractionResponse('```json\n{"items":[{"kind":"memory","data":{"text":"Dog is Biscuit"}}, {"kind":"skill","data":{"name":"x","description":"y","body":"z"}}]}\n```').length,2);
  assert.throws(()=>parseSleepExtractionResponse('not json'),/sleep extractor/);
  let seen; const fakeLlm={ async *stream(opts){ seen=opts; yield {type:'text-delta',text:'{"items":[{"kind":"memory","data":{"text":"Dog is Biscuit"}}]}'}; yield {type:'usage',usage:{inputTokens:5,outputTokens:7,totalTokens:12}}; yield {type:'finish',reason:{kind:'stop'}}; } };
  const ex=createDshLlmSleepExtractor({getLlm:async()=>fakeLlm,getSelection:()=>'unused'});
  let error=''; try{ await ex.extract({batch}); }catch(e){ error=e.message; }
  assert.ok(error.includes('default model selection'));
  const ex2=createDshLlmSleepExtractor({getLlm:async()=>fakeLlm,getSelection:()=>({provider:'p',model:'m'})}); const out=await ex2.extract({batch}); assert.equal(out.items.length,1); assert.equal(out.items[0].data.text,'Dog is Biscuit'); assert.equal(out.model,'m'); assert.equal(out.usage.totalTokens,12); assert.equal(seen.provider,'p');
});

test('default sleep extractor reports host model failure codes and never parses failed streams', async () => {
  const { createDshLlmSleepExtractor } = await import('../host-hooks.js');
  const batch={events:[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'hello'}]}}]};
  const failed={ async *stream(){ yield {type:'text-delta',text:'{"items":[]}'}; yield {type:'finish',reason:{kind:'error',failure:{code:'TRANSPORT',message:'DeepSeek Messages transport failed'}}}; } };
  const ex=createDshLlmSleepExtractor({getLlm:async()=>failed,getSelection:()=>({provider:'p',model:'m'})});
  let message=''; try{ await ex.extract({batch}); }catch(e){ message=e.message; } assert.ok(message.includes('error')); assert.ok(message.includes('TRANSPORT'));
  const aborted={ async *stream(){ yield {type:'finish',reason:{kind:'aborted'}}; } };
  const ex2=createDshLlmSleepExtractor({getLlm:async()=>aborted,getSelection:()=>({provider:'p',model:'m'})});
  message=''; try{ await ex2.extract({batch}); }catch(e){ message=e.message; } assert.ok(message.includes('aborted'));
  const missing={ async *stream(){ yield {type:'text-delta',text:'{"items":[]}'}; } };
  const ex3=createDshLlmSleepExtractor({getLlm:async()=>missing,getSelection:()=>({provider:'p',model:'m'})});
  message=''; try{ await ex3.extract({batch}); }catch(e){ message=e.message; } assert.ok(message.includes('missing'));
});