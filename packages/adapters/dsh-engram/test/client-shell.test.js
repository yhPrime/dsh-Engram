import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));

function loadModule(react, extra = {}) {
  let definition; const listeners = new Map();
  const window = { __ModuleLoader__: { load(d) { definition = d; } }, devicePixelRatio: 1, __listeners: listeners,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); } };
  const document = { hidden: false, documentElement: { addEventListener() {}, removeEventListener() {} }, body: { addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {} };
  const performance = { now: () => Date.now() };
  const ctx = vm.createContext({ window, document, performance, require: (name) => { if (name === 'react') return react; throw new Error('unexpected require ' + name); }, ...extra });
  new vm.Script(fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(ctx);
  assert.equal(definition.id, 'dsh-engram'); const plugin = definition.factory(ctx.require); return { definition, plugin, window, document };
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
  const icon = byOwner['sidebar.panellist'].component(); assert.equal(icon.type, 'svg'); assert.equal(icon.props.viewBox, '0 0 16 16');
  assert.deepEqual(icon.children.map((child) => child.type), ['path', 'path', 'circle'], 'sidebar uses the legacy Engram spiral mark instead of a text E');
  assert.equal(icon.children[0].props.d, 'M8 2.6A5.4 5.4 0 1 1 3.07 10.7'); assert.equal(icon.children[1].props.d, 'M8 5.2A2.8 2.8 0 1 1 5.44 9.4');
  assert.equal(icon.children[2].props.fill, 'currentColor');
  const page = byOwner.main.component(); const tree = walk(page); const tabs = tree.filter((n) => n.props && n.props.role === 'tab'); assert.equal(tabs.length, 6); assert.deepEqual(tabs.map((t) => t.children.join('')), ['Star map','Knowledge map','Inbox','Skills','Runtime trace','Controls']); assert.ok(tree.some((n) => n.props && n.props.role === 'tabpanel'));
});


test('client fetches host View JSON for the active tab and stores its result', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[];
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=initial; if(!setters[i]) setters[i]=(v)=>{ states[i]=typeof v==='function'?v(states[i]):v; }; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ return fn(); } };
  const fetch=async (url)=>{ calls.push(url); return { ok:true, status:200, json:async()=>({ok:true,view:{marker:'hello-from-host'}}) }; };
  const { plugin }=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  cursor=0; byOwner.main.component(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(calls,['engram-api/view?name=inbox'], 'the initial workbench must be the lightweight inbox before any star-map request'); assert.equal(states[1].status,'ready'); assert.deepEqual(states[1].view,{marker:'hello-from-host'});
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
  const controls=tree.find(n=>n.type && n.type.name==='ControlsPanel'); assert.ok(controls,'Controls workbench is a dedicated component');
  const panelTree=walk(controls.type(controls.props));
  const row=panelTree.find(n=>n.props && n.props['data-engram-switch']==='ui.star-map.labels'); assert.ok(row); const btn=walk(row).find(n=>n.props && n.props['data-engram-command']==='controls.setEnabled:ui.star-map.labels'); assert.ok(btn);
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

test('client shell uses DSH alias theme classes and token stylesheet across light and dark', () => {
  const react={ createElement(type,props,...children){ return {type,props:props??{},children}; }, useState(v){ return [v,()=>{}]; } };
  const {plugin}=loadModule(react); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  const tree=walk(byOwner.main.component()); const root=tree.find(n=>n.props && n.props['data-engram-client']==='bound'); assert.ok(root);
  assert.equal(root.props['data-engram-theme'],'dsh-alias-tokens'); assert.equal(root.props.className,'engram-shell');
  const css=tree.find(n=>n.type==='style').children.join('');
  for(const token of ['--dsw-alias-label-primary','--dsw-alias-label-secondary','--dsw-alias-bg-layer-1','--dsw-alias-bg-layer-2','--dsw-alias-card-fill','--dsw-alias-card-fill-hover','--dsw-alias-border-l2','--dsw-alias-border-l3']) assert.ok(css.includes(token),token);
  for(const selector of ['.engram-hero','.engram-tabs','.engram-tab','.engram-workbench','.engram-card','.engram-badge','.engram-canvas-wrap','.engram-detail','.engram-toolbar']) assert.ok(css.includes(selector),selector);
  assert.match(css, /\.engram-shell\s*\{[^}]*box-sizing:\s*border-box/, 'root must include its own padding in the 100% width at host-constrained widths');
  assert.ok(css.includes('[data-engram-client] button:hover:not(:disabled)'));
  assert.ok(css.includes('[data-engram-client] button:disabled'));
  assert.ok(css.includes('[data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select'));
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css),false,'no literal colors in the injected stylesheet');
  assert.ok(css.includes('backdrop-filter: blur(12px) saturate(1.12)'),'floating tab bar keeps a legible glass fallback plus blur');
  assert.ok(css.includes('transition: none;') && css.includes('prefers-reduced-motion: reduce'),'motion respects the user preference');
  assert.ok(css.includes('box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 18%, transparent)'),'input focus ring follows the theme token');
  assert.ok(css.includes('@media (max-width: 760px)') && css.includes('min-width: 88px'),'narrow screens keep the navigation usable');
  assert.ok(/.engram-shell\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/.test(css),'root fills the host pane and contains layout');
  assert.ok(/\.engram-scroll\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto/.test(css),'workbench gets an explicit internal vertical scroller');
  const tabs=tree.filter(n=>n.props && n.props.role==='tab'); assert.equal(tabs.length,6);
  assert.ok(tabs.every(tab=>tab.props.className==='engram-tab')); assert.equal(tabs[0].props['aria-selected'],'false'); assert.equal(tabs[2].props['aria-selected'],'true');
  assert.equal(tree.find(n=>n.type==='h1' && n.props.className==='engram-title').children.join(''),'Engram');
  const subtitle=tree.find(n=>n.type==='p' && n.props.className==='engram-subtitle'); assert.equal(subtitle.props.className,'engram-subtitle'); assert.ok(subtitle.children.join('').length>0);
  assert.ok(tree.some(n=>n.type==='button' && n.children.join('')==='Refresh'));
});

function uiHarness(active, view, extra = {}) {
  const states = [active, { status: 'ready', view, error: null }]; const setters = []; const refs = []; const pending = []; const cleanups = []; let cursor = 0; let pageHooks = 0;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; if (!setters[i]) setters[i] = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }; return [states[i], setters[i]]; },
    useRef(initial) { const i = cursor++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
    useEffect(fn) { pending.push(fn); },
  };
  const { plugin, window: mockWindow } = loadModule(react, extra); const { ctx, regs } = fakeCtx(); plugin.apply(ctx); const page = regs.find((r) => r.owner === 'main').value.component;
  return { states, setters, refs, pending, react, page, window: mockWindow,
    renderPage() { cursor = 0; const out = page(); pageHooks = cursor; const tree = walk(out); pending.length = 0; return tree; },
    renderChild(element) { cursor = pageHooks; pending.length = 0; const out = element.type(element.props); return walk(out); },
    commit() { for (const c of cleanups.splice(0)) c(); for (const fn of pending.splice(0)) { const c = fn(); if (typeof c === 'function') cleanups.push(c); } },
  };
}
function expandFunction(element) { assert.equal(typeof element.type, 'function'); return walk(element.type({ ...element.props, children: element.children.length === 1 ? element.children[0] : element.children })); }
function fakeCanvas() {
  const ops = []; const arcs = []; const texts = []; const listeners = {}; const gradients = [];
  const ctx = {
    clearRect(...a) { ops.push(['clearRect', ...a]); }, fillRect(...a) { ops.push(['fillRect', ...a]); }, save() { ops.push(['save']); }, restore() { ops.push(['restore']); }, translate(...a) { ops.push(['translate', ...a]); }, scale(...a) { ops.push(['scale', ...a]); }, beginPath() {}, closePath() {}, fill() { ops.push(['fill']); }, stroke() { ops.push(['stroke']); },
    createRadialGradient(...a) { const g = { args: a, stops: [], addColorStop(offset, color) { this.stops.push([offset, color]); } }; gradients.push(g); return g; },
    createLinearGradient(...a) { const g = { args: a, stops: [], addColorStop(offset, color) { this.stops.push([offset, color]); } }; gradients.push(g); return g; },
    moveTo(...a) { ops.push(['moveTo', ...a]); }, lineTo(...a) { ops.push(['lineTo', ...a]); }, arc(...a) { arcs.push(a); ops.push(['arc', ...a]); }, ellipse(...a) { ops.push(['ellipse', ...a]); }, fillText(text, x, y) { texts.push([text, x, y]); ops.push(['text', text]); },
    setTransform(...a) { ops.push(['setTransform', ...a]); }, setLineDash(...a) { ops.push(['setLineDash', ...a]); }, drawImage(...a) { ops.push(['drawImage', ...a]); }, rect(...a) { ops.push(['rect', ...a]); }, roundRect(...a) { ops.push(['roundRect', ...a]); }, measureText(text) { return { width: String(text).length * 6.5 }; },
  };
  const canvas = { width: 960, height: 560, style: {}, getContext(kind) { assert.equal(kind, '2d'); return ctx; }, getBoundingClientRect() { return { left: 0, top: 0, width: 960, height: 560 }; }, addEventListener(type, fn) { listeners[type] = fn; }, removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; } };
  return { canvas, ctx, ops, arcs, texts, listeners, gradients };
}
function starView() {
  return { enabled: true, view: 'star-map', data: {
    root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' },
    themes: [{ id: 'theme-work', theme: 'work', label: 'Work', shape: 'dodecahedron', count: 2 }, { id: 'theme-life', theme: 'life', label: 'Life', shape: 'dodecahedron', count: 1 }],
    nodes: [
      { id: 'memory-1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', revision: 4, title: 'Release checklist', theme: 'work', themeId: 'theme-work', shape: 'octahedron', updatedAt: '2026-12-23T12:00:00.000Z' },
      { id: 'experience-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 2, title: 'Verify backups', theme: 'work', themeId: 'theme-work', shape: 'cube', updatedAt: '2026-12-23T12:01:00.000Z' },
      { id: 'skill-1', typeId: 'skill.entry', schemaVersion: 1, state: 'active', revision: 3, title: 'Release handbook', theme: 'life', themeId: 'theme-life', shape: 'icosahedron', updatedAt: '2026-12-23T12:02:00.000Z' },
    ],
    edges: [{ id: 'edge-1', fromId: 'memory-1', toId: 'skill-1', relation: 'related-to' }],
  }, starSwitches: [
    { id: 'ui.star-map.labels', enabled: false }, { id: 'ui.star-map.layers', enabled: true }, { id: 'ui.star-map.relations', enabled: true },
    { id: 'ui.star-map.motion', enabled: false }, { id: 'ui.star-map.breathing', enabled: false }, { id: 'ui.star-map.stardust', enabled: false },
  ] };
}

test('star map opens on the ported legacy v0.61.1 star-sea renderer, labels off, flags and layers stay available', () => {
  let clock = Date.now() + 1000; const frames = []; let cancelled = 0; const raf = { requestAnimationFrame(fn) { frames.push(fn); return frames.length; }, cancelAnimationFrame() { cancelled += 1; } };
  const harness = uiHarness('star-map', starView(), raf); const tree = harness.renderPage();
  assert.equal(tree.some((n) => n.type === 'pre'), false, 'the raw JSON debug shell is gone');
  const host = tree.find((n) => n.type && n.type.name === 'StarMapPanel'); assert.ok(host); assert.equal(host.props.data.nodes.length, 3); assert.equal(host.props.switchMap['ui.star-map.labels'], false);
  const first = fakeCanvas(); const starTree = harness.renderChild(host); const canvasNode = starTree.find((n) => n.type === 'canvas'); assert.ok(canvasNode);
  assert.equal(canvasNode.props['data-engram-star-layout-selected'], 'orbit'); assert.equal(canvasNode.props['data-engram-star-projection'], 'perspective-3d'); assert.equal(canvasNode.props['data-engram-star-renderer'], 'legacy-v0.61.1-port', 'orbit uses the ported legacy renderer');
  canvasNode.props.ref.current = first.canvas; harness.commit();
  const tick = () => { assert.ok(frames.length, 'legacy renderer schedules a frame'); const fn = frames.pop(); frames.length = 0; fn(clock); clock += 16; }; tick();
  assert.equal(first.texts.length, 0, 'labels off draws no text');
  assert.ok(first.ops.filter((o) => o[0] === 'fillRect').length >= 1, 'legacy vignette is painted');
  assert.ok(first.gradients.length >= 1, 'legacy halos use radial gradients');
  assert.ok(first.arcs.length >= 10, 'the legacy starfield/node halos are painted');
  assert.equal(first.ops.filter((o) => o[0] === 'ellipse').length, 0, 'no flat screen-space ellipses');
  assert.equal(typeof first.listeners.pointerdown, 'function'); assert.equal(typeof first.listeners.wheel, 'function');
  const flags = starTree.filter((n) => n.props && n.props['data-engram-star-switch']); assert.equal(flags.length, 6); assert.deepEqual(flags.map((n) => n.props['aria-pressed']), ['false', 'true', 'true', 'false', 'false', 'false']);
  harness.commit(); assert.ok(cancelled >= 1, 'effect cleanup cancels the pending animation frame');
});

test('ported star-sea keeps labels off until enabled, exposes label text, and still hands over to the layered renderer', () => {
  let clock = Date.now() + 2000; const frames = []; const raf = { requestAnimationFrame(fn) { frames.push(fn); return frames.length; }, cancelAnimationFrame() {} };
  const harness = uiHarness('star-map', starView(), raf); const tree = harness.renderPage(); const host = tree.find((n) => n.type && n.type.name === 'StarMapPanel'); assert.ok(host);
  const labelledHost = { ...host, props: { ...host.props, switchMap: { ...host.props.switchMap, 'ui.app.labels': true, 'ui.star-map.labels': true } } };
  const offTree = harness.renderChild(host); const off = fakeCanvas(); offTree.find((n) => n.type === 'canvas').props.ref.current = off.canvas; harness.commit(); assert.ok(frames.length); frames.pop()(clock); frames.length = 0;
  assert.equal(off.texts.length, 0, 'labels remain off by default');
  const onTree = harness.renderChild(labelledHost); const on = fakeCanvas(); onTree.find((n) => n.type === 'canvas').props.ref.current = on.canvas; harness.commit(); frames.pop()(clock += 16); frames.length = 0;
  assert.ok(on.texts.length > 0, 'enabling labels paints text through the ported label pass'); assert.ok(on.texts.some((t) => ['Work', 'Life', 'Engram', 'Release checklist', 'Verify backups', 'Release handbook'].some((label) => String(t[0]).includes(label))), 'real theme, root or atom labels are drawn');
  onTree.find((n) => n.props && n.props['data-engram-star-layout'] === 'layers').props.onClick(); const layerTree = harness.renderChild(labelledHost); const layerCanvas = layerTree.find((n) => n.type === 'canvas'); assert.equal(layerCanvas.props['data-engram-star-renderer'], 'star-sea-layers'); assert.equal(layerCanvas.props['data-engram-star-layout-selected'], 'layers');
  const layer = fakeCanvas(); layerCanvas.props.ref.current = layer.canvas; harness.commit(); if (frames.length) frames.pop()(clock += 16); frames.length = 0; assert.ok(layer.arcs.length > 0, 'layered mode still renders nodes'); assert.ok(layer.texts.length > 0, 'labels are still honoured in layered mode');
  const toggles = []; const controlled = { ...host, props: { ...host.props, onToggle: (id, enabled) => toggles.push([id, enabled]) } }; const ctree = harness.renderChild(controlled); ctree.find((n) => n.props && n.props['data-engram-star-switch'] === 'ui.star-map.labels').props.onClick(); ctree.find((n) => n.props && n.props['data-engram-star-switch'] === 'ui.star-map.relations').props.onClick(); assert.deepEqual(toggles, [['ui.star-map.labels', true], ['ui.star-map.relations', false]]);
});
test('inbox landing stays lazy; ported star map mounts on demand with legacy orbit drag, wheel zoom, reset, hover and node selection', () => {
  let rafCalls = 0; const frames = []; let clock = Date.now() + 1000; const raf = { requestAnimationFrame(fn) { rafCalls += 1; frames.push(fn); return rafCalls; }, cancelAnimationFrame() {} };
  const harness = uiHarness('inbox', { enabled: true, view: 'inbox', data: { total: 0, items: [], experience: { total: 0, items: [], sources: [] } } }, raf);
  const home = harness.renderPage(); assert.equal(home.some((n) => n.type && n.type.name === 'StarMapPanel'), false); assert.equal(home.some((n) => n.type === 'canvas'), false); assert.equal(rafCalls, 0, 'no animation frame is scheduled by the landing workbench');
  const tab = home.find((n) => n.props && n.props.role === 'tab' && n.children.join('') === 'Star map'); assert.ok(tab); tab.props.onClick();
  assert.equal(harness.states[0], 'star-map'); harness.states[1] = { status: 'ready', view: starView(), error: null };
  const tree = harness.renderPage(); const host = tree.find((n) => n.type && n.type.name === 'StarMapPanel'); assert.ok(host);
  const richHost = { ...host, props: { ...host.props, switchMap: { ...host.props.switchMap, 'ui.star-map.stardust': true, 'ui.star-map.relations': true, 'ui.star-map.motion': true, 'ui.star-map.breathing': true } } };
  const richTree = harness.renderChild(richHost); const canvas = richTree.find((n) => n.type === 'canvas'); const rich = fakeCanvas(); canvas.props.ref.current = rich.canvas; frames.length = 0; harness.commit();
  const pump = (count = 1) => { for (let i = 0; i < count; i += 1) { assert.ok(frames.length, 'renderer has a pending frame'); const fn = frames.pop(); frames.length = 0; fn(clock); clock += 16; } };
  pump(24);
  assert.equal(canvas.props['data-engram-star-render-style'], 'legacy-star-sea'); assert.equal(canvas.props['data-engram-star-renderer'], 'legacy-v0.61.1-port'); assert.equal(rich.texts.length, 0, 'labels off draws no text');
  assert.ok(rich.gradients.length >= 20, 'legacy star cores and halos use radial gradients');
  assert.ok(rich.ops.filter(o=>o[0]==='fillRect').length >= 24, 'vignette is drawn per legacy frame');
  assert.ok(rich.arcs.length > 100, 'star dust and hot cores are painted');
  assert.ok(rich.ops.some(o=>o[0]==='lineTo'), 'star rays and relation edges are strokes');
  const zoomIn = richTree.find((n) => n.props && n.props['data-engram-star-zoom'] === 'in'); assert.ok(zoomIn); zoomIn.props.onClick();
  let zoomTree = harness.renderChild(richHost); let reset = zoomTree.find((n) => n.props && n.props['data-engram-star-zoom'] === 'reset'); const zoomText = reset.children.join(''); assert.notEqual(zoomText, '100%', 'orbit zoom button drives the legacy camera'); assert.ok(Number.parseInt(zoomText, 10) > 100);
  pump(3);
  const beforeTurn = rich.arcs.slice(-120).map((a) => [a[0], a[1], a[2]]);
  rich.listeners.pointerdown({ button: 0, clientX: 480, clientY: 280, pointerId: 1 });
  const winListeners = harness.window.__listeners; const fireWin = (type, event) => { for (const fn of [...(winListeners.get(type) || [])]) fn(event); };
  fireWin('pointermove', { clientX: 548, clientY: 304, pointerId: 1, target: rich.canvas }); fireWin('pointerup', { clientX: 548, clientY: 304, pointerId: 1, target: rich.canvas });
  pump(4); assert.notDeepEqual(rich.arcs.slice(-120).map((a) => [a[0], a[1], a[2]]), beforeTurn, 'dragging rotates the legacy camera');
  assert.equal(typeof rich.listeners.wheel, 'function'); const beforeWheel = Number.parseInt(reset.children.join(''), 10); let prevented = false; rich.listeners.wheel({ deltaY: -100, clientX: 480, clientY: 280, preventDefault() { prevented = true; } }); assert.ok(prevented, 'wheel zoom keeps the page from scrolling');
  zoomTree = harness.renderChild(richHost); reset = zoomTree.find((n) => n.props && n.props['data-engram-star-zoom'] === 'reset'); const afterWheel = Number.parseInt(reset.children.join(''), 10); assert.ok(afterWheel > beforeWheel, 'wheel zoom updates the legacy camera zoom label');
  reset.props.onClick(); pump(30); const resetTree = harness.renderChild(richHost); assert.equal(resetTree.find((n) => n.props && n.props['data-engram-star-zoom'] === 'reset').children.join(''), '100%', 'reset fits the legacy camera at 100%');
  const offset = rich.ops.length; pump(1); const frameOps = rich.ops.slice(offset); const points = frameOps.filter((o) => o[0] === 'translate').map((o) => [o[1], o[2]]).filter(([x, y]) => x > 0 && y > 0 && x < 960 && y < 560); let hovered = false; for (const [x, y] of points) { fireWin('pointermove', { target: rich.canvas, clientX: x, clientY: y }); if (rich.canvas.style.cursor === 'pointer') { hovered = true; break; } } assert.ok(hovered, 'hovering a projected legacy node changes the cursor');
  let selectedTree = null; let detail = null; let hx = null;
  for (const [x, y] of points) {
    fireWin('pointermove', { target: rich.canvas, clientX: x, clientY: y });
    if (rich.canvas.style.cursor !== 'pointer') continue;
    rich.listeners.pointerdown({ button: 0, clientX: x, clientY: y, pointerId: 2 });
    fireWin('pointerup', { clientX: x, clientY: y, pointerId: 2, target: rich.canvas });
    selectedTree = harness.renderChild(richHost);
    detail = selectedTree.find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-star-detail'));
    if (detail && detail.props['data-engram-star-detail']) { hx = [x, y]; break; }
  }
  assert.ok(hx, 'a projected legacy atom is clickable');
  assert.ok(detail && detail.props['data-engram-star-detail'], 'clicking a legacy-picked node opens the detail');
  assert.ok(['Release checklist', 'Verify backups', 'Release handbook'].some((title) => walk(detail).some((n) => n.children.join('').includes(title))));
  assert.ok(selectedTree.find((n) => n.type === 'canvas').props.onKeyDown, 'keyboard exploration remains attached to the canvas');
});

test('knowledge tree, inbox summary and runtime trace render structured themed panels rather than raw View JSON', () => {
  const treeData = { themes: [{ themeId: 'theme-work', theme: 'work', label: 'Work', count: 2, children: [{ typeId: 'memory.fact', label: 'memory', shape: 'octahedron', count: 1, nodes: [{ id: 'memory-1', title: 'Release checklist', state: 'active', revision: 4 }] }, { typeId: 'experience.lesson', label: 'experience', shape: 'cube', count: 1, nodes: [{ id: 'experience-1', title: 'Verify backups', state: 'verified', revision: 2 }] }] }] };
  const treeH = uiHarness('knowledge-tree', { enabled: true, view: 'knowledge-tree', data: treeData }); const treeRoot = treeH.renderPage(); const treeHost = treeRoot.find((n) => n.type && n.type.name === 'KnowledgeTreePanel'); assert.ok(treeHost); const treeView = walk(treeHost.type(treeHost.props)); assert.ok(treeView.some((n) => Object.prototype.hasOwnProperty.call(n.props || {}, 'data-engram-tree'))); assert.ok(treeView.some((n) => n.props && n.props['data-engram-theme-card'] === 'theme-work')); assert.ok(walk(treeView).some((n) => n.children.join('') === 'Release checklist')); assert.ok(walk(treeView).some((n) => n.children.join('') === 'Verify backups'));
  const inboxH = uiHarness('inbox', { enabled: true, view: 'inbox', data: { total: 2, items: [{ id: 'memory-1', typeId: 'memory.fact', state: 'candidate', revision: 1, title: 'Candidate memory', actions: [] }, { id: 'skill-1', typeId: 'skill.entry', state: 'draft', revision: 1, title: 'Draft skill', actions: [] }] } }); const inboxRoot = inboxH.renderPage(); const inboxHost = inboxRoot.find((n) => n.type && n.type.name === 'InboxSummary'); assert.ok(inboxHost); const summary = walk(inboxHost.type(inboxHost.props)); assert.ok(summary.some((n) => n.props && n.props.className === 'engram-grid')); assert.equal(summary.filter((n) => n.props && String(n.props.className).includes('engram-card')).length, 2); assert.ok(walk(summary).some((n) => n.children.join('') === 'Memory')); assert.ok(walk(summary).some((n) => n.children.join('') === 'Skill')); assert.equal(inboxRoot.some((n) => n.type === 'pre'), false);
  const traceH = uiHarness('runtime-trace', { enabled: true, view: 'runtime-trace', data: { runs: [{ id: 'run-42', kind: 'sleep', status: 'failed', startedAt: '2026-12-23T12:00:00.000Z', endedAt: '2026-12-23T12:00:01.250Z', error: 'model timeout', stats: { items: 0, skipped: 2, nested: true } }, { id: 'run-43', kind: 'sleep', status: 'succeeded', startedAt: '2026-12-23T12:05:00.000Z', endedAt: null, stats: {} }], outbox: [{ id: 'o1', eventType: 'node.updated', subjectId: 'memory-1', revision: 5, createdAt: '2026-12-23T12:00:02.000Z' }] } }); const traceRoot = traceH.renderPage(); const traceHost = traceRoot.find((n) => n.type && n.type.name === 'TracePanel'); assert.ok(traceHost); const trace = walk(traceHost.type(traceHost.props)); assert.ok(trace.some((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-trace'))); const runs = trace.filter((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-run')); assert.deepEqual(runs.map((n) => n.props['data-engram-run']), ['run-42', 'run-43']); assert.ok(walk(runs[0]).some((n) => n.children.join('') === 'failed')); assert.ok(walk(runs[0]).some((n) => String(n.children?.join('') || '').includes('model timeout'))); assert.ok(walk(runs[0]).some((n) => n.children.join('') === 'items: 0')); assert.ok(walk(runs[0]).some((n) => n.children.join('') === 'skipped: 2')); assert.ok(walk(trace).some((n) => n.children.join('') === 'node.updated')); assert.ok(walk(trace).some((n) => n.children.join('') === 'memory-1')); assert.ok(walk(trace).some((n) => n.children.join('').includes('revision 5')));
});

test('disabled, empty and error workbench states render as theme-aware guidance instead of JSON', () => {
  const disabled = uiHarness('inbox', { enabled: false, view: 'inbox', data: null, reason: 'disabled by feature switch' }); const dtree = disabled.renderPage();
  const dEmpty = dtree.find((n) => n.type && n.type.name === 'EmptyState'); assert.ok(dEmpty); const dview = expandFunction(dEmpty); assert.ok(dview.some((n) => n.props && n.props.className === 'engram-empty')); assert.ok(dview.some((n) => String(n.children?.join('') || '').includes('disabled by a feature switch'))); assert.equal(dtree.some((n) => n.type === 'pre'), false);
  const emptyStar = uiHarness('star-map', { enabled: true, view: 'star-map', data: { root: { id: 'engram-root', title: 'Engram' }, themes: [], nodes: [], edges: [] }, starSwitches: [] }); const et = emptyStar.renderPage(); const emptyHost = et.find((n) => n.type && n.type.name === 'StarMapPanel'); assert.ok(emptyHost); const es = emptyStar.renderChild(emptyHost);
  const sEmpty = es.find((n) => n.type && n.type.name === 'EmptyState'); assert.ok(sEmpty); assert.ok(expandFunction(sEmpty).some((n) => n.props && n.props.className === 'engram-empty'));
  const failing = uiHarness('inbox', null); failing.states[1] = { status: 'error', view: null, error: 'network down' }; const failed = failing.renderPage();
  assert.ok(failed.some((n) => n.type === 'button' && n.children.join('') === 'Refresh')); assert.ok(failed.some((n) => n.type && n.type.name === 'EmptyState'));
  const errorBody = failed.filter((n) => n.type && n.type.name === 'EmptyState').flatMap((n) => expandFunction(n)); assert.ok(errorBody.some((n) => String(n.children?.join('') || '').includes('View load failed: network down'))); assert.equal(failed.some((n) => n.type === 'pre'), false);
});
