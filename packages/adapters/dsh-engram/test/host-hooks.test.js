import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreStepHandler, lastUserMessage, textOfContent, DISCLOSURE_SOURCE_KIND, RULE_RECALL_SOURCE_KIND } from '../host-hooks.js';

function user(id, text) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }
function factory(calls) { return (input) => { calls.push(input); return { id: 'injected-' + calls.length, ...input }; }; }
function semanticRuntime(cardResult, overrides = {}) {
  const trace = [];
  const card = () => (typeof cardResult === 'function' ? cardResult() : cardResult);
  const runtime = { services: {
    indexEngine: { semanticObserve(event) { trace.push(['observe', event]); return overrides.observe ? overrides.observe(event) : { accepted: true }; } },
    disclosureGate: {
      semanticCard(ctx) { trace.push(['card', ctx]); return overrides.card ? overrides.card(ctx, card) : card(); },
      bindSemanticCardMessages(id, ids) { trace.push(['bind', id, ids]); return overrides.bind ? overrides.bind(id, ids) : true; },
    },
  } };
  return { runtime, trace };
}
const okCard = { status: 'ok', injected: true, cardId: 'card-1', messages: [{ content: 'fixed source text' }, { content: 'second' }] };

test('missing user, reject and non-user sources leave the decision untouched without runtime observation', async () => {
  let runtimeCalls = 0; const h = createPreStepHandler({ getRuntime: async () => { runtimeCalls += 1; return null; }, createUserMessage: factory([]) });
  const base = { kind: 'continue', messages: [], extraField: 1 }; let nextCalled = false;
  const out = await h({ agent: { id: 's' }, turn: 1, messages: [] }, async () => { nextCalled = true; return base; });
  assert.equal(out, base); assert.equal(nextCalled, true);
  const reject = { kind: 'reject', reason: 'stop' }; const a2 = await h({ agent: { id: 's' }, turn: 1, messages: [user('u1', 'q')] }, async () => reject); assert.equal(a2, reject);
  const assistant = { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'q' }] };
  const a3 = await h({ agent: { id: 's' }, turn: 1, messages: [assistant] }, async () => base); assert.equal(a3, base);
  const empty = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '   ' }] };
  const a4 = await h({ agent: { id: 's' }, turn: 1, messages: [empty] }, async () => base); assert.equal(a4, base);
  assert.equal(runtimeCalls, 0);
});

test('semanticCard-only: observe then card then bind, append each ok/injected message while preserving the decision fields', async () => {
  const { runtime, trace } = semanticRuntime(okCard);
  const made = []; const messages = [user('u1', '  query text  ')]; const decision = { kind: 'continue', messages: [...messages], startsRequestSeries: true };
  const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: factory(made) });
  const out = await h({ agent: { id: 'a' }, turn: 2, messages }, async () => decision);
  assert.notEqual(out, decision); assert.equal(out.startsRequestSeries, true); assert.equal(out.messages.length, 3); assert.equal(out.messages[0], messages[0]);
  assert.deepEqual(trace.map((entry) => entry[0]), ['observe', 'card', 'bind']);
  assert.equal(trace[0][1].text, 'query text'); assert.equal(trace[0][1].kind, 'user.message'); assert.equal(trace[0][1].actorRole, 'user'); assert.equal(trace[0][1].sourceKind, 'conversation');
  assert.deepEqual(trace[1][1], { sessionId: 'a', turnId: '2', contextEpoch: 'dsh-compaction-v1:0' }); assert.equal(Object.isFrozen(trace[1][1]), true);
  assert.deepEqual(trace[2], ['bind', 'card-1', ['injected-1', 'injected-2']]);
  assert.equal(made.length, 2); assert.deepEqual(made[0], { content: [{ type: 'text', text: 'fixed source text' }], source: { kind: DISCLOSURE_SOURCE_KIND, form: 'notice', summary: 'Engram disclosure references' } });
  assert.equal(made[1].content[0].text, 'second'); assert.equal(out.messages[1].id, 'injected-1'); assert.equal(out.messages[2].id, 'injected-2'); assert.equal(decision.messages.length, 1);
});

test('same last user message is injected at most once per agent; a new user message observes and injects again', async () => {
  const { runtime, trace } = semanticRuntime({ ...okCard, messages: [{ content: 'hit' }] }); const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: factory([]) });
  const agent = { id: 'agent-dedupe' }; const m1 = user('u1', 'one'); const m2 = user('u2', 'two'); const decision = (m) => ({ kind: 'continue', messages: [m] });
  assert.equal((await h({ agent, turn: 1, messages: [m1] }, async () => decision(m1))).messages.length, 2);
  const secondDecision = decision(m1); const second = await h({ agent, turn: 1, messages: [m1] }, async () => secondDecision);
  assert.equal(second, secondDecision); assert.equal(second.messages.length, 1);
  await h({ agent, turn: 1, messages: [m2] }, async () => decision(m2));
  assert.deepEqual(trace.filter((entry) => entry[0] === 'observe').map((entry) => entry[1].text), ['one', 'two']);
  assert.equal(trace.filter((entry) => entry[0] === 'card').length, 2);
});

test('semanticCard errors and unavailable runtime are swallowed without changing the decision', async () => {
  const logs = []; const logger = { warn: (...args) => logs.push(args) }; const err = new Error('boom');
  const { runtime, trace } = semanticRuntime(undefined, { card() { throw err; } });
  const h = createPreStepHandler({ getRuntime: async () => runtime, createUserMessage: factory([]), logger });
  const decision = { kind: 'continue', messages: [user('u1', 'x')] }; const out = await h({ agent: { id: 'a' }, turn: 1, messages: decision.messages }, async () => decision);
  assert.equal(out, decision); assert.equal(trace.filter((entry) => entry[0] === 'card').length, 1); assert.equal(logs.length, 1); assert.equal(logs[0][1], err);
  const h2 = createPreStepHandler({ getRuntime: async () => null, createUserMessage: factory([]) }); const d2 = { kind: 'continue', messages: decision.messages };
  assert.equal(await h2({ agent: { id: 'a' }, turn: 1, messages: decision.messages }, async () => d2), d2);
});

test('failed readiness, card errors and non-ok results do not poison retries for the same user message', async () => {
  const msg = user('retry', 'retry query'); let ready = false; let mode = 'error'; let cards = 0;
  const runtime = semanticRuntime(undefined, { card() { cards += 1; if (mode === 'error') { mode = 'ok'; throw new Error('transient'); } return { ...okCard, messages: [{ content: 'hit after retry' }] }; } }).runtime;
  const h = createPreStepHandler({ getRuntime: async () => (ready ? runtime : null), createUserMessage: factory([]), logger: { warn() {} } });
  const d = () => ({ kind: 'continue', messages: [msg] }); const agent = { id: 'retry-agent' };
  assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 1, 'runtime not ready -> no injection');
  ready = true;
  assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 1, 'card error -> no injection, not marked');
  assert.equal(cards, 1, 'retry after error did call semanticCard');
  assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 2, 'successful retry injects');
  assert.equal((await h({ agent, turn: 1, messages: [msg] }, async () => d())).messages.length, 1, 'after success deduped'); assert.equal(cards, 2);
  const t0Msg = user('t0retry', 't0 query'); let t0 = true;
  const t0Runtime = semanticRuntime(() => (t0 ? { status: 'abstain', injected: false, messages: [] } : okCard)).runtime;
  const h2 = createPreStepHandler({ getRuntime: async () => t0Runtime, createUserMessage: factory([]) }); const t0Agent = { id: 't0-agent' };
  assert.equal((await h2({ agent: t0Agent, turn: 1, messages: [t0Msg] }, async () => ({ kind: 'continue', messages: [t0Msg] }))).messages.length, 1);
  t0 = false; assert.equal((await h2({ agent: t0Agent, turn: 1, messages: [t0Msg] }, async () => ({ kind: 'continue', messages: [t0Msg] }))).messages.length, 3, 'T0 did not poison same-message retry');
});

test('text extraction only joins text blocks and lastUserMessage ignores empty strings and injection sources', () => {

  assert.equal(RULE_RECALL_SOURCE_KIND, 'engram-rule-recall');
  assert.notEqual(RULE_RECALL_SOURCE_KIND, DISCLOSURE_SOURCE_KIND, 'rule T3 source is distinct from the legacy T1 disclosure source');
  assert.equal(lastUserMessage([user('u', 'question'), { role: 'user', source: { kind: RULE_RECALL_SOURCE_KIND }, content: [{ type: 'text', text: 'host generated rule block' }] }]).id, 'u', 'rule blocks are never mistaken for a new user question');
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

// ---- M2c-2a: pre-step hot capture wiring (new tests; existing disclosure behavior above is unchanged) ----
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';

function hotRoot(t, prefix = 'engram-m2c2a-hooks-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ } });
  return root;
}

test('real 20-plugin runtime: pre-step captures 记住/remember as a builtin-hot-rules candidate, graph-organize activates it and find sees it immediately', async (t) => {
  const rt = await createEngramRuntime({ dataRoot: hotRoot(t) });
  t.after(async () => { try { await rt.dispose(); } catch { /* disposed */ } });
  const logs = [];
  const h = createPreStepHandler({
    getAdapter: async () => rt.services.serverAdapter,
    getRuntime: async () => rt,
    createUserMessage: factory([]),
    logger: { warn: (...args) => logs.push(args) },
  });
  const agent = { id: 'm2c2a-session' };
  const first = user('m2c2a-u1', '记住：用户喝茶 m2c2ahotprestep');
  const messages = [first];
  const decision = { kind: 'continue', messages: [...messages] };
  const out = await h({ agent, messages }, async () => decision);
  assert.equal(out, decision, 'T1 material injection is M3; the disclosure decision itself is unchanged');
  assert.equal(logs.length, 0);
  const store = rt.services.sqliteStore;
  const events = store.all('SELECT event_id, session_id, kind, actor_role, source_kind, event_text FROM engram_auto_events');
  assert.equal(events.length, 1);
  assert.equal(events[0].session_id, 'm2c2a-session');
  assert.equal(events[0].kind, 'user.message');
  assert.equal(events[0].actor_role, 'user');
  assert.equal(events[0].source_kind, 'conversation');
  assert.equal(events[0].event_text, '记住：用户喝茶 m2c2ahotprestep');
  assert.match(events[0].event_id, /^m2c2a-session:[1-9]\d*$/);
  const rows = store.all('SELECT candidate_id, event_id, kind, operation, data_json, source_refs_json, extractor, policy_version FROM engram_auto_candidates');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event_id, events[0].event_id);
  assert.equal(rows[0].kind, 'memory');
  assert.equal(rows[0].operation, 'remember');
  assert.deepEqual(JSON.parse(rows[0].data_json), { text: '用户喝茶 m2c2ahotprestep', kind: 'preference' });
  assert.deepEqual(JSON.parse(rows[0].source_refs_json), [events[0].event_id]);
  assert.equal(rows[0].extractor, 'builtin-hot-rules');
  assert.equal(rows[0].policy_version, 'hot-rules-v0');
  assert.equal(rt.services.autoProduction.status().status, 'ready');

  const report = rt.services.graphOrganize.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 1);
  assert.equal(report.active, 1);
  assert.equal(report.dormant, 0);
  assert.equal(report.rejected, 0);
  assert.equal(report.failed, 0);
  const found = rt.services.disclosureGate.find('m2c2ahotprestep');
  assert.equal(found.status, 'ok');
  assert.equal(found.results.length, 1, 'the remembered preference is active and immediately findable');
  assert.deepEqual(store.all('SELECT operation, data_json FROM engram_auto_candidates').map((row) => [row.operation, JSON.parse(row.data_json).text]), [['remember', '用户喝茶 m2c2ahotprestep']]);

  const again = await h({ agent, messages }, async () => decision);
  assert.equal(again.kind, 'continue');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_auto_events').n, 1, 'the same user message is not observed twice');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_auto_candidates').n, 1, 'the same user message does not duplicate candidates');
});

test('real runtime: 继续 / 今天天气 produce zero candidates, while 更正为 and 忘记 produce correct/forget candidates', async (t) => {
  const rt = await createEngramRuntime({ dataRoot: hotRoot(t) });
  t.after(async () => { try { await rt.dispose(); } catch { /* disposed */ } });
  const h = createPreStepHandler({
    getAdapter: async () => rt.services.serverAdapter,
    getRuntime: async () => rt,
    createUserMessage: factory([]),
  });
  const agent = { id: 'm2c2a-mixed' };
  const send = async (id, text) => {
    const msg = user(id, text);
    const decision = { kind: 'continue', messages: [msg] };
    assert.equal(await h({ agent, messages: [msg] }, async () => decision), decision);
  };
  await send('u1', '继续');
  await send('u2', '今天天气怎么样？');
  await send('u3', '忘记带伞');
  const store = rt.services.sqliteStore;
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_auto_events').n, 3);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_auto_candidates').n, 0, '继续/天气/忘记带伞 all stay zero candidates');
  await send('u4', '更正为：用户喝咖啡 m2c2ahotcorrect');
  await send('u5', '忘记：用户喝茶 m2c2ahotforget');
  const rows = store.all('SELECT operation, data_json, extractor, policy_version FROM engram_auto_candidates ORDER BY seq ASC');
  assert.deepEqual(rows.map((row) => [row.operation, JSON.parse(row.data_json).text, row.extractor, row.policy_version]), [
    ['correct', '用户喝咖啡 m2c2ahotcorrect', 'builtin-hot-rules', 'hot-rules-v0'],
    ['forget', '用户喝茶 m2c2ahotforget', 'builtin-hot-rules', 'hot-rules-v0'],
  ]);
  assert.equal(rt.services.autoProduction.status().hotPending, 0);
});

test('runtime without auto-production: pre-step hot capture is skipped with zero warnings and no auto tables', async (t) => {
  const manifest = [
    'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub',
    'memory-pack', 'experience-pack', 'skill-pack', 'embedding-local', 'index-engine', 'disclosure-gate',
    'graph-organize', 'view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter',
  ];
  const rt = await createEngramRuntime({ dataRoot: hotRoot(t, 'engram-m2c2a-noauto-'), manifest, dependencyTimeoutMs: 120 });
  t.after(async () => { try { await rt.dispose(); } catch { /* disposed */ } });
  assert.equal(rt.services.autoProduction, undefined);
  const logs = [];
  const h = createPreStepHandler({
    getAdapter: async () => rt.services.serverAdapter,
    getRuntime: async () => rt,
    createUserMessage: factory([]),
    logger: { warn: (...args) => logs.push(args) },
  });
  const msg = user('u1', '记住：用户喝茶 m2c2ahotnoauto');
  const decision = { kind: 'continue', messages: [msg] };
  const out = await h({ agent: { id: 'm2c2a-noauto' }, messages: [msg] }, async () => decision);
  assert.equal(out, decision);
  assert.equal(logs.length, 0);
  assert.equal(rt.services.sqliteStore.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'engram_auto_%'").length, 0);
});

test('pre-step awaits a slow flushHot only up to its budget, logs timeout, and returns the original decision; flush errors are swallowed too', async (t) => {
  const observed = [];
  const slow = {
    services: { autoProduction: {
      observe(event) { observed.push(event); return { accepted: true }; },
      flushHot() { return new Promise(() => {}); },
    } },
  };
  const logs = [];
  const slowHandler = createPreStepHandler({
    getAdapter: async () => null,
    getRuntime: async () => slow,
    createUserMessage: factory([]),
    hotFlushTimeoutMs: 35,
    logger: { warn: (...args) => logs.push(args) },
  });
  const msg = user('slow', '记住：用户喝茶 m2c2ahotslow');
  const decision = { kind: 'continue', messages: [msg] };
  const started = Date.now();
  const out = await slowHandler({ agent: { id: 'slow-session' }, messages: [msg] }, async () => decision);
  const elapsed = Date.now() - started;
  assert.equal(out, decision);
  assert.ok(elapsed >= 25 && elapsed < 500, 'flushHot budget bounds the pre-step wait, took ' + elapsed + 'ms');
  assert.equal(observed.length, 1);
  assert.equal(observed[0].text, '记住：用户喝茶 m2c2ahotslow');
  assert.equal(observed[0].kind, 'user.message');
  assert.match(observed[0].eventId, /^slow-session:[1-9]\d*$/);
  assert.equal(logs.length, 1);
  assert.match(logs[0][0], /timed out/);
  await slowHandler({ agent: { id: 'slow-session' }, messages: [msg] }, async () => decision);
  assert.equal(observed.length, 1, 'a timed-out flush does not cause the same message to be observed again');
  slow.services.autoProduction.flushHot = () => Promise.reject(new Error('never leak'));
  const second = user('slow-2', '记住：用户喝咖啡 m2c2ahotslowtwo');
  const secondDecision = { kind: 'continue', messages: [second] };
  const secondOut = await slowHandler({ agent: { id: 'slow-session-2' }, messages: [second] }, async () => secondDecision);
  assert.equal(secondOut, secondDecision);
  assert.equal(logs.length, 2);
  assert.match(logs[1][0], /failed/);
});
