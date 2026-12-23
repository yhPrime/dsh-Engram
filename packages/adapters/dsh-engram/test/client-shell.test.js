import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));

function loadModule(react, extra = {}) {
  let definition;
  const window = { __ModuleLoader__: { load(d) { definition = d; } } };
  const ctx = vm.createContext({ window, require: (name) => { if (name === 'react') return react; throw new Error('unexpected require ' + name); }, ...extra });
  new vm.Script(fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(ctx);
  assert.equal(definition.id, 'dsh-engram'); const plugin = definition.factory(ctx.require); return { definition, plugin };
}
function fakeCtx(initial = 'en') {
  const regs = []; const effects = []; const dicts = new Map(); const bound = new Map(); const listeners = new Set();
  let active = initial; let snapshot = Object.freeze({ active, locales: [{ id: 'zh' }, { id: 'en' }, { id: 'ja' }], revision: 0 });
  function publish() { snapshot = Object.freeze({ active, locales: snapshot.locales, revision: snapshot.revision + 1 }); for (const fn of [...listeners]) fn(); }
  const locale = {
    getSnapshot() { return snapshot; },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    register(ns, table) { if (dicts.has(ns)) throw new Error('duplicate locale namespace ' + ns); dicts.set(ns, table); publish(); let live = true; return () => { if (!live) return; live = false; if (dicts.get(ns) === table) dicts.delete(ns); publish(); }; },
    bind(ns) { if (!bound.has(ns)) bound.set(ns, (key, params) => { const table = dicts.get(ns); const template = (table && table[active] && table[active][key]) ?? (table && table.en && table.en[key]) ?? key; return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }); return bound.get(ns); },
    setLocale(id) { if (!['en', 'zh', 'ja'].includes(id)) throw new Error('unsupported locale ' + id); active = id; publish(); },
  };
  const ctx = { slots: { inject(owner, cb) { regs.push({ owner, value: cb() }); }, register(opts, component) { return { opts, component }; } }, locale, effect(fn) { effects.push(fn()); } };
  return { ctx, regs, locale, effects, dicts };
}
function walk(node) { if (Array.isArray(node)) return node.flatMap(walk); if (!node || typeof node !== 'object') return []; return [node, ...walk(node.children ?? [])]; }

test('client factory registers sidebar entry and same-id main panel through slots', () => {
  const react = { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(v) { return [v, () => {}]; } };
  const { definition, plugin } = loadModule(react); assert.equal(definition.id, 'dsh-engram'); assert.deepEqual([...plugin.inject], ['slots', 'locale']); const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
  assert.equal(regs.length, 2); const byOwner = Object.fromEntries(regs.map((r) => [r.owner, r.value]));
  assert.deepEqual(Object.keys(byOwner).sort(), ['main', 'sidebar.panellist']);
  assert.equal(byOwner.main.opts.name, 'main'); assert.equal(byOwner.main.opts.key, 'engram'); assert.equal(typeof byOwner.main.component, 'function');
  assert.equal(byOwner['sidebar.panellist'].opts.name, 'sidebar.panellist'); assert.equal(byOwner['sidebar.panellist'].opts.id, 'engram'); assert.equal(byOwner['sidebar.panellist'].opts.order, 90); assert.equal(byOwner['sidebar.panellist'].opts.label, 'Engram'); assert.equal(typeof byOwner['sidebar.panellist'].component, 'function');
  const icon = byOwner['sidebar.panellist'].component(); assert.equal(icon.type, 'span'); assert.equal(icon.children.join(''), 'E');
  const page = byOwner.main.component(); const tree = walk(page); const tabs = tree.filter((n) => n.props && n.props.role === 'tab'); assert.equal(tabs.length, 6); assert.deepEqual(tabs.map((t) => t.children.join('')), ['Star map','Knowledge map','Inbox','Skills','Runtime trace','Controls']); assert.ok(tree.some((n) => n.props && n.props.role === 'tabpanel'));
});


test('client fetches host View JSON for the active tab and stores its result', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[];
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=initial; if(!setters[i]) setters[i]=(v)=>{ states[i]=typeof v==='function'?v(states[i]):v; }; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ return fn(); } };
  const fetch=async (url)=>{ calls.push(url); return { ok:true, status:200, json:async()=>({ok:true,view:{marker:'hello-from-host'}}) }; };
  const { plugin }=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  cursor=0; byOwner.main.component(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(calls,['engram-api/view?name=star-map']); assert.equal(states[1].status,'ready'); assert.deepEqual(states[1].view,{marker:'hello-from-host'});
});
test('controls tab renders real switches and posts controls.setEnabled then reloads View', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[]; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'controls' : initial); if(!setters[i]) setters[i]=(v)=>{ states[i]=typeof v==='function'?v(states[i]):v; }; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const controlsView={enabled:true,view:'controls',data:{switches:[{id:'ui.star-map.labels',title:'Labels',enabled:false,override:null}]}};
  const fetch=async (url,opts={})=>{ calls.push({url,method:opts.method||'GET',body:opts.body}); if(url.startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view:controlsView})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  cursor=0; byOwner.main.component(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0));
  assert.equal(states[1].status,'ready'); cursor=0; const page=byOwner.main.component(); const tree=walk(page);
  const row=tree.find(n=>n.props && n.props['data-engram-switch']==='ui.star-map.labels'); assert.ok(row); const btn=walk(row).find(n=>n.props && n.props['data-engram-command']==='controls.setEnabled:ui.star-map.labels'); assert.ok(btn);
  await btn.props.onClick(); await new Promise(r=>setTimeout(r,0));
  const post=calls.find(c=>c.url==='engram-api/command'); assert.ok(post); assert.equal(post.method,'POST'); assert.deepEqual(JSON.parse(post.body),{action:'controls.setEnabled',input:{id:'ui.star-map.labels',enabled:true}});
  assert.equal(states[2].status,'ok'); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=controls')).length>=2);
});
test('inbox candidate renders reviewer-gated memory.promote and sends nodeId/revision/reviewer', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[]; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'inbox' : initial); if(!setters[i]) setters[i]=(v)=>{states[i]=typeof v==='function'?v(states[i]):v;}; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const inbox={enabled:true,view:'inbox',data:{total:1,items:[{id:'m-1',typeId:'memory.fact',state:'candidate',revision:7,title:'Candidate memory',actions:['promote']}]}};
  const fetch=async (url,opts={})=>{ calls.push({url,method:opts.method||'GET',body:opts.body}); if(url.startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view:inbox})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  cursor=0; byOwner.main.component(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0)); assert.equal(states[1].status,'ready');
  cursor=0; let page=byOwner.main.component(); let btn=walk(page).find(n=>n.props && n.props['data-engram-command']==='memory.promote'); assert.ok(btn); assert.equal(btn.props.disabled,true);
  const input=walk(page).find(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-reviewer')); assert.ok(input); input.props.onChange({target:{value:'alice'}}); cursor=0; page=byOwner.main.component(); btn=walk(page).find(n=>n.props && n.props['data-engram-command']==='memory.promote'); assert.equal(btn.props.disabled,false);
  await btn.props.onClick(); await new Promise(r=>setTimeout(r,0));
  const post=calls.find(c=>c.url==='engram-api/command'); assert.ok(post); assert.deepEqual(JSON.parse(post.body),{action:'memory.promote',input:{nodeId:'m-1',expectedRevision:7,reviewer:'alice'}}); assert.equal(states[2].status,'ok');
});

test('skills tab renders external overlay state and sends external.enable then reloads View', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[]; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'skill-manager' : initial); if(!setters[i]) setters[i]=(v)=>{states[i]=typeof v==='function'?v(states[i]):v;}; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const view={enabled:true,view:'skill-manager',data:{items:[]},external:{entries:[{id:'0:a',name:'Alpha',displayPath:'a',alias:'alpha-0a',status:'disabled',effective:false},{id:'0:b',name:'Beta',displayPath:'b',alias:'beta-0b',status:'active',effective:true},{id:'0:c',name:'Gamma',displayPath:'c',alias:'gamma-0c',status:'ignored',effective:false},{id:'0:d',name:'Beta',displayPath:'d',alias:'beta-0d',status:'shadowed',effective:false,shadowedBy:'0:b'},{id:'0:e',name:'Epsilon',displayPath:'e',alias:'epsilon-0e',status:'changed',effective:false}],ignoredCount:1,disabledCount:1,activeCount:1,shadowedCount:1}};
  const fetch=async (url,opts={})=>{ calls.push({url,method:opts.method||'GET',body:opts.body}); if(url.startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  cursor=0; byOwner.main.component(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0)); assert.equal(states[1].status,'ready');
  cursor=0; let page=byOwner.main.component(); let tree=walk(page); const byItem=(id)=>tree.filter(n=>n.props && n.props['data-engram-external-id']===id && n.props['data-engram-command']);
  assert.deepEqual(byItem('0:a').map(n=>n.props['data-engram-command']).sort(),['external.enable','external.ignore']);
  assert.deepEqual(byItem('0:b').map(n=>n.props['data-engram-command']).sort(),['external.disable','external.fork','external.ignore']);
  assert.deepEqual(byItem('0:c').map(n=>n.props['data-engram-command']),['external.restore']);
  assert.deepEqual(byItem('0:d').map(n=>n.props['data-engram-command']).sort(),['external.disable','external.ignore','external.prefer']);
  assert.deepEqual(byItem('0:e').map(n=>n.props['data-engram-command']).sort(),['external.acceptChanges','external.disable','external.ignore']);
  const prefer=byItem('0:d').find(n=>n.props['data-engram-command']==='external.prefer'); await prefer.props.onClick(); await new Promise(r=>setTimeout(r,0)); const preferPost=calls.filter(c=>c.url==='engram-api/command' && c.method==='POST').find(c=>c.body && JSON.parse(c.body).action==='external.prefer'); assert.ok(preferPost); assert.deepEqual(JSON.parse(preferPost.body),{action:'external.prefer',input:{id:'0:d'}});
  const enable=byItem('0:a').find(n=>n.props['data-engram-command']==='external.enable'); await enable.props.onClick(); await new Promise(r=>setTimeout(r,0));
  const post=calls.find(c=>c.url==='engram-api/command' && c.method==='POST' && c.body && JSON.parse(c.body).action==='external.enable'); assert.ok(post); assert.deepEqual(JSON.parse(post.body),{action:'external.enable',input:{id:'0:a'}}); assert.equal(states[2].status,'ok'); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=skill-manager')).length>=2);
});

test('skills revise opens an editor and posts complete replacement content', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[]; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'skill-manager' : initial); if(!setters[i]) setters[i]=(v)=>{states[i]=typeof v==='function'?v(states[i]):v;}; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const view={enabled:true,view:'skill-manager',data:{items:[{id:'sk-1',name:'Old skill',description:'Old description',state:'active',revision:4,tags:['old'],actions:['revise','deprecate','retire']}]}};
  const fetch=async (url,opts={})=>{ calls.push({url,method:opts.method||'GET',body:opts.body}); if(url.startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  const render=()=>{cursor=0; return walk(byOwner.main.component());};
  render(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0)); assert.equal(states[1].status,'ready');
  let tree=render(); const open=tree.find(n=>n.props && n.props['data-engram-command']==='skill.revise.open'); assert.ok(open); assert.equal(open.children.join(''),'revise');
  open.props.onClick(); tree=render(); assert.ok(tree.some(n=>n.props && n.props['data-engram-revise-form']==='sk-1'));
  assert.equal(tree.find(n=>n.props && n.props['data-engram-command']==='skill.revise').props.disabled,true);
  const change=(key,value)=>{ const t=render(); const field=t.find(n=>n.props && n.props['data-engram-revise-field']===key); assert.ok(field,key); field.props.onChange({target:{value}}); };
  assert.equal(states[4].name,'Old skill'); assert.equal(states[4].description,'Old description'); assert.equal(states[4].tags,'old'); assert.equal(states[4].body,'');
  change('name','Revised skill'); change('description','Fresh description'); change('tags','core, tools, '); change('body','## Steps\nDo the new thing.');
  tree=render(); const save=tree.find(n=>n.props && n.props['data-engram-command']==='skill.revise'); assert.equal(save.props.disabled,false);
  await save.props.onClick(); await new Promise(r=>setTimeout(r,0));
  const post=calls.find(c=>c.url==='engram-api/command' && c.method==='POST'); assert.ok(post); assert.deepEqual(JSON.parse(post.body),{action:'skill.revise',input:{nodeId:'sk-1',expectedRevision:4,name:'Revised skill',description:'Fresh description',body:'## Steps\nDo the new thing.',tags:['core','tools']}});
  assert.equal(states[2].status,'ok'); assert.equal(states[4],null); tree=render(); assert.ok(!tree.some(n=>n.props && n.props['data-engram-revise-form'])); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=skill-manager')).length>=2);
});


test('skills draft template fills the form and posts a typed skill.draft command', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[]; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'skill-manager' : initial); if(!setters[i]) setters[i]=(v)=>{states[i]=typeof v==='function'?v(states[i]):v;}; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const view={enabled:true,view:'skill-manager',data:{items:[]}};
  const fetch=async (url,opts={})=>{ calls.push({url,method:opts.method||'GET',body:opts.body}); if(url.startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  const render=()=>{cursor=0; return walk(byOwner.main.component());};
  render(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0)); assert.equal(states[1].status,'ready');
  let tree=render(); let create=tree.find(n=>n.props && n.props['data-engram-command']==='skill.draft'); assert.ok(create); assert.equal(create.props.disabled,true);
  const template=tree.find(n=>n.props && n.props['data-engram-command']==='skill.template'); assert.ok(template); template.props.onClick(); assert.equal(states[5].name,'My workflow'); assert.ok(states[5].body.includes('## Steps'));
  const change=(key,value)=>{ const t=render(); const field=t.find(n=>n.props && n.props['data-engram-draft-field']===key); assert.ok(field,key); field.props.onChange({target:{value}}); };
  change('name','  Release checklist  '); change('tags','ops, release, ');
  tree=render(); create=tree.find(n=>n.props && n.props['data-engram-command']==='skill.draft'); assert.equal(create.props.disabled,false); await create.props.onClick(); await new Promise(r=>setTimeout(r,0));
  const post=calls.find(c=>c.url==='engram-api/command' && c.method==='POST'); assert.ok(post); assert.deepEqual(JSON.parse(post.body),{action:'skill.draft',input:{name:'Release checklist',description:'A reusable workflow captured as an Engram skill.',whenToUse:'When this workflow applies.',tags:['ops','release'],body:'## Purpose\nDescribe the outcome.\n\n## Steps\n1. First step.\n2. Second step.'}});
  assert.equal(states[2].status,'ok'); assert.equal(JSON.stringify(states[5]),JSON.stringify({name:'',description:'',whenToUse:'',tags:'',body:''})); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=skill-manager')).length>=2);
});
test('client registers bilingual copy through the Client locale service, updates live and restores fallback on disposal', () => {
  let subscribed = 0; let unsubscribed = 0;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(v) { return [v, () => {}]; },
    useSyncExternalStore(subscribe, getSnapshot) { const off = subscribe(() => {}); subscribed += 1; const value = getSnapshot(); off(); unsubscribed += 1; return value; },
  };
  const { plugin } = loadModule(react); const { ctx, regs, locale, effects, dicts } = fakeCtx();
  plugin.apply(ctx);
  assert.equal(effects.length, 1); assert.equal(locale.getSnapshot().revision, 1);
  const table = dicts.get('engram'); assert.ok(table);
  assert.deepEqual(Object.keys(table.zh).sort(), Object.keys(table.en).sort());
  assert.ok(Object.values(table.en).every((value) => typeof value === 'string' && value.length > 0));
  assert.ok(Object.values(table.zh).every((value) => typeof value === 'string' && value.length > 0));
  assert.strictEqual(locale.bind('engram'), locale.bind('engram'));
  const byOwner = Object.fromEntries(regs.map((r) => [r.owner, r.value])); const page = byOwner.main.component;
  const labels = (tree) => tree.filter((n) => n.props && n.props.role === 'tab').map((t) => t.children.join(''));
  let tree = walk(page());
  assert.deepEqual(labels(tree), ['Star map', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.equal(tree.find((n) => n.type === 'p').children.join(''), 'Host-connected workbench shell.');
  assert.equal(subscribed, 1); assert.equal(unsubscribed, 1);
  locale.setLocale('zh');
  tree = walk(page());
  assert.deepEqual(labels(tree), ['星图', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  assert.equal(tree.find((n) => n.type === 'p').children.join(''), '已连接宿主的 Engram 工作台。');
  assert.equal(locale.getSnapshot().active, 'zh'); assert.equal(locale.getSnapshot().revision, 2);
  assert.equal(locale.bind('engram')('command.failed', { error: 'boom' }), '命令失败：boom');
  locale.setLocale('ja');
  tree = walk(page());
  assert.deepEqual(labels(tree), ['Star map', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  effects[0]();
  locale.setLocale('zh');
  tree = walk(page());
  assert.deepEqual(labels(tree), ['Star map', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.equal(tree.find((n) => n.type === 'p').children.join(''), 'Host-connected workbench shell.');
  const beforeReapply = locale.getSnapshot().revision;
  plugin.apply(ctx);
  assert.equal(locale.getSnapshot().revision, beforeReapply + 1);
  tree = walk(page());
  assert.deepEqual(labels(tree), ['星图', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  effects[1](); effects[1]();
});

test('inbox experience forms post source registration, trimmed evidence and outcome payloads then reload View', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[]; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'inbox' : initial); if(!setters[i]) setters[i]=(v)=>{states[i]=typeof v==='function'?v(states[i]):v;}; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const view={enabled:true,view:'inbox',data:{total:0,items:[],experience:{total:2,items:[{id:'exp-1',title:'Lesson one',state:'active',revision:4,theme:'ops',updatedAt:'2026-12-23T00:00:02.000Z',evidenceCount:1,feedbackCount:0,lastOutcome:null},{id:'exp-2',title:'Lesson two',state:'candidate',revision:1,theme:null,updatedAt:'2026-12-23T00:00:01.000Z',evidenceCount:0,feedbackCount:0,lastOutcome:null}],sources:[{id:'src-1',kind:'conversation',uri:'session://a',title:'Session A',createdAt:'2026-12-23T00:00:00.000Z'}]}}};
  const fetch=async (url,opts={})=>{ calls.push({url,method:opts.method||'GET',body:opts.body}); if(url.startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  const render=()=>{cursor=0; return walk(byOwner.main.component());};
  render(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0)); assert.equal(states[1].status,'ready');
  let tree=render(); const byNode=(id)=>tree.filter(n=>n.props && n.props['data-engram-node']===id && n.props['data-engram-experience-action']);
  assert.deepEqual(byNode('exp-1').map(n=>n.props['data-engram-experience-action']).sort(),['evidence','outcome']);
  assert.equal(tree.find(n=>n.props && n.props['data-engram-experience-counts']==='exp-1').children.join(''),'1 evidence · 0 outcomes');
  assert.equal(tree.some(n=>n.props && n.props['data-engram-experience-form']),false);
  await byNode('exp-1').find(n=>n.props['data-engram-experience-action']==='evidence').props.onClick();
  tree=render(); assert.equal(tree.find(n=>n.props && n.props['data-engram-experience-form']).props['data-engram-experience-form'],'evidence');
  const field=(key,value)=>{ const t=render(); const input=t.find(n=>n.props && (n.props['data-engram-experience-field']===key || n.props['data-engram-experience-source-field']===key)); assert.ok(input,'missing field '+key); if(value!==undefined) input.props.onChange({target:{value}}); return input; };
  assert.equal(field('sourceId').props.value,'src-1'); assert.equal(field('stance').props.value,'supports');
  field('excerpt','  Ran in CI  '); field('independenceKey','  team-a  '); field('actor','  alice  ');
  tree=render(); let submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.attachEvidence'); assert.ok(submit); assert.equal(submit.props.disabled,false);
  await submit.props.onClick(); await new Promise(r=>setTimeout(r,0));
  let posts=calls.filter(c=>c.url==='engram-api/command' && c.method==='POST').map(c=>JSON.parse(c.body));
  assert.deepEqual(posts[0],{action:'experience.attachEvidence',input:{nodeId:'exp-1',sourceId:'src-1',stance:'supports',excerpt:'Ran in CI',independenceKey:'team-a',actor:'alice'}});
  assert.equal(states[6],null); assert.equal(states[2].status,'ok'); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=inbox')).length>=2);
  tree=render(); const outcome=byNode('exp-1').find(n=>n.props['data-engram-experience-action']==='outcome'); await outcome.props.onClick();
  tree=render(); assert.equal(tree.find(n=>n.props && n.props['data-engram-experience-form']).props['data-engram-experience-form'],'outcome');
  field('outcome','hurt'); field('note','  Broke staging  ');
  tree=render(); submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.recordOutcome'); assert.ok(submit); assert.equal(submit.props.disabled,false);
  await submit.props.onClick(); await new Promise(r=>setTimeout(r,0));
  posts=calls.filter(c=>c.url==='engram-api/command' && c.method==='POST').map(c=>JSON.parse(c.body));
  assert.deepEqual(posts[1],{action:'experience.recordOutcome',input:{nodeId:'exp-1',outcome:'hurt',note:'Broke staging'}});
  assert.equal(states[6],null); assert.equal(states[2].status,'ok');
  tree=render(); assert.equal(field('kind').props.value,'conversation'); field('kind','manual'); field('uri','  doc://runbook  '); field('title','  Runbook  ');
  tree=render(); submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.addSource'); assert.ok(submit); await submit.props.onClick(); await new Promise(r=>setTimeout(r,0));
  posts=calls.filter(c=>c.url==='engram-api/command' && c.method==='POST').map(c=>JSON.parse(c.body));
  assert.deepEqual(posts[2],{action:'experience.addSource',input:{kind:'manual',uri:'doc://runbook',title:'Runbook'}});
  assert.equal(JSON.stringify(states[7]),JSON.stringify({kind:'conversation',uri:'',title:''})); assert.equal(states[2].status,'ok');
});

test('experience evidence form disables attachment without sources and handles an empty directory', async () => {
  const states=[]; const setters=[]; let cursor=0; let effectRuns=0;
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=(i===0 ? 'inbox' : initial); if(!setters[i]) setters[i]=(v)=>{states[i]=typeof v==='function'?v(states[i]):v;}; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ if(effectRuns++===0) return fn(); return ()=>{}; } };
  const view={enabled:true,view:'inbox',data:{total:0,items:[],experience:{total:1,items:[{id:'exp-1',title:'Lesson one',state:'candidate',revision:1,evidenceCount:0,feedbackCount:0,lastOutcome:null}],sources:[]}}};
  const fetch=async (url)=>{ if(String(url).startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; throw new Error('unexpected '+url); };
  const {plugin}=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value])); const render=()=>{cursor=0; return walk(byOwner.main.component());};
  render(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0)); let tree=render();
  assert.equal(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-experience-empty')),false);
  const open=tree.find(n=>n.props && n.props['data-engram-experience-action']==='evidence'); await open.props.onClick(); tree=render();
  assert.ok(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-experience-no-sources')));
  const attach=tree.find(n=>n.props && n.props['data-engram-command']==='experience.attachEvidence'); assert.equal(attach.props.disabled,true);
  const cancel=tree.find(n=>n.props && n.props['data-engram-command']==='experience.attachEvidence.cancel'); await cancel.props.onClick(); tree=render();
  assert.equal(tree.some(n=>n.props && n.props['data-engram-experience-form']),false);
  states[1]={status:'ready',view:{enabled:true,view:'inbox',data:{total:0,items:[],experience:{total:0,items:[],sources:[]}}}};
  tree=render(); assert.ok(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-experience-empty')));
});

test('client shell surfaces, controls and state styles use DSH alias theme tokens across light and dark', () => {
  const react={ createElement(type,props,...children){ return {type,props:props??{},children}; }, useState(v){ return [v,()=>{}]; } };
  const {plugin}=loadModule(react); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  const tree=walk(byOwner.main.component()); const root=tree.find(n=>n.props && n.props['data-engram-client']==='bound'); assert.ok(root);
  assert.equal(root.props['data-engram-theme'],'dsh-alias-tokens');
  assert.equal(root.props.style.color,'var(--dsw-alias-label-primary)');
  assert.equal(root.props.style.background,'var(--dsw-alias-bg-base)');
  assert.equal(root.props.style.border,'1px solid var(--dsw-alias-border-l2)');
  const css=tree.find(n=>n.type==='style').children.join('');
  for(const token of ['--dsw-alias-label-primary','--dsw-alias-label-secondary','--dsw-alias-bg-layer-2','--dsw-alias-card-fill','--dsw-alias-card-fill-hover','--dsw-alias-border-l3']) assert.ok(css.includes(token),token);
  assert.ok(css.includes('[data-engram-client] button:hover:not(:disabled)'));
  assert.ok(css.includes('[data-engram-client] button:disabled'));
  assert.ok(css.includes('[data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select'));
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css),false,'no literal colors in the injected stylesheet');
  const tabs=tree.filter(n=>n.props && n.props.role==='tab'); assert.equal(tabs.length,6);
  assert.equal(tabs[0].props.style.background,'var(--dsw-alias-bg-layer-2)');
  assert.equal(tabs[0].props.style.border,'1px solid var(--dsw-alias-border-l3)');
  assert.equal(tabs[1].props.style.color,'var(--dsw-alias-label-secondary)');
  assert.equal(tree.find(n=>n.type==='p').props.style.color,'var(--dsw-alias-label-secondary)');
  const panel=tree.find(n=>n.props && n.props.role==='tabpanel'); assert.equal(panel.props.style.background,'var(--dsw-alias-bg-layer-1)'); assert.equal(panel.props.style.color,'var(--dsw-alias-label-primary)');
  const pre=tree.find(n=>n.type==='pre'); assert.equal(pre.props.style.background,'var(--dsw-alias-bg-layer-2)'); assert.equal(pre.props.style.border,'1px solid var(--dsw-alias-border-l2)');
});
