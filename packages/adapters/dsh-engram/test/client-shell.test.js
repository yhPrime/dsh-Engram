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

function skillStudioFixtures() {
  const items = [
    { id: 'auto-1', name: 'Release rehearsal', description: 'Rehearse a release path before shipping', state: 'draft', revision: 2, tags: ['release', 'review'], revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 120 }], updatedAt: '2026-12-24T02:20:00.000Z', actions: ['activate', 'revise', 'retire'], origin: 'sleep' },
    { id: 'manual-1', name: 'Handwritten SOP', description: 'Manually captured procedure', state: 'draft', revision: 1, tags: ['sop'], revHash: 'c'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'd'.repeat(64), size: 90 }], updatedAt: '2026-12-24T02:10:00.000Z', actions: ['activate', 'revise', 'retire'], origin: 'local' },
    { id: 'active-1', name: 'Daily review', description: 'Review stale facts every morning', state: 'active', revision: 4, tags: ['review'], revHash: 'e'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'f'.repeat(64), size: 77 }], updatedAt: '2026-12-24T01:00:00.000Z', actions: ['deprecate', 'retire', 'revise'], origin: 'local' },
  ];
  const detailFor = (item, over = {}) => ({ ...item, whenToUse: 'Use before every production release.', disableModelInvocation: false, userInvocable: true, body: '## Purpose\nRehearse the release path before shipping.\n\n- Confirm the rollback owner\n- Verify the checklist', markdown: '---\nname: ' + item.name + '\n---\n\n' + '## Purpose\nRehearse the release path before shipping.', history: [{ revision: 1, state: 'draft', revHash: 'a'.repeat(64), actor: 'sleep-runtime', reason: 'sleep:batch-7', createdAt: '2026-12-24T02:15:00.000Z' }], reviews: [], provenance: { origin: 'local' }, ...over });
  const details = {
    'auto-1': detailFor(items[0], { provenance: { origin: 'sleep', sourceId: 'session-42', batchId: 'batch-7', createdAt: '2026-12-24T02:15:00.000Z' }, reviews: [{ id: 'r1', decision: 'approve', reviewer: 'previous-reviewer', note: 'kept history', createdAt: '2026-12-24T02:16:00.000Z' }] }),
    'manual-1': detailFor(items[1]), 'active-1': detailFor(items[2]),
  };
  const external = { entries: [
    { id: '0:a', name: 'Alpha', displayPath: 'a', alias: 'alpha-0a', status: 'disabled', effective: false },
    { id: '0:b', name: 'Beta', displayPath: 'b', alias: 'beta-0b', status: 'active', effective: true },
    { id: '0:c', name: 'Gamma', displayPath: 'c', alias: 'gamma-0c', status: 'ignored', effective: false },
    { id: '0:d', name: 'Beta', displayPath: 'd', alias: 'beta-0d', status: 'shadowed', effective: false, shadowedBy: '0:b' },
    { id: '0:e', name: 'Epsilon', displayPath: 'e', alias: 'epsilon-0e', status: 'changed', effective: false },
  ], ignoredCount: 1, disabledCount: 1, activeCount: 1, shadowedCount: 1, changedCount: 1, indexedCount: 4, actions: [] };
  return { view: { enabled: true, view: 'skill-manager', data: { generatedAt: '2026-12-24T03:00:00.000Z', total: items.length, items }, external }, details };
}

function skillStudioFetch(fx, calls) {
  return async (url, options = {}) => {
    const target = String(url); calls.push({ url: target, method: options.method || 'GET', body: options.body });
    if (options.method === 'POST') return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    const u = new URL(target, 'http://local'); const nodeId = u.searchParams.get('nodeId');
    if (nodeId) { const detail = fx.details[nodeId]; return detail ? { ok: true, status: 200, json: async () => ({ ok: true, view: { ...fx.view, data: { ...fx.view.data, detail } } }) } : { ok: false, status: 404, json: async () => ({ ok: false, error: 'missing detail' }) }; }
    return { ok: true, status: 200, json: async () => ({ ok: true, view: fx.view }) };
  };
}
async function openSkillStudio(options = {}) {
  const fx = skillStudioFixtures(); const calls = [];
  const harness = uiHarness('skill-manager', fx.view, { fetch: skillStudioFetch(fx, calls) }, options.locale || 'en');
  const page = harness.renderPage(); const host = page.find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host, 'skill studio is the mounted skill-manager workbench');
  let tree = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0));
  tree = harness.renderChild(host);
  return { fx, calls, harness, host, tree };
}

test('skill studio lands on pending drafts and reads the full document and provenance on selection', async () => {
  const { calls, harness, host, tree } = await openSkillStudio();
  const draftTab = tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts'); assert.equal(draftTab.props['aria-selected'], 'true');
  const auto = tree.find((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1'); assert.ok(auto); assert.equal(auto.props['aria-pressed'], 'true');
  assert.ok(tree.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1')); assert.equal(tree.some((n) => n.props && n.props['data-engram-skill-row'] === 'active-1'), false, 'draft filter hides active skills');
  assert.ok(calls.some((c) => c.url.includes('nodeId=auto-1')), 'selection fetches the detailed read model');
  const detail = tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.ok(detail); assert.equal(detail.props['data-engram-skill-detail-status'], 'ready');
  const serialized = JSON.stringify(detail);
  assert.ok(serialized.includes('Use before every production release.'), 'whenToUse is visible to the reviewer'); assert.ok(serialized.includes('Rehearse the release path before shipping.'), 'the actual skill document is rendered');
  assert.ok(serialized.includes('session-42') && serialized.includes('batch-7'), 'sleep provenance is visible'); assert.ok(serialized.includes('previous-reviewer') && serialized.includes('kept history'), 'review history is visible');
  assert.ok(tree.some((n) => n.props && n.props['data-engram-skill-action'] === 'activate'));
  const activeTab = tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'active'); activeTab.props.onClick();
  let switched = harness.renderChild(host); assert.ok(switched.find((n) => n.props && n.props['data-engram-skill-row'] === 'active-1')); assert.equal(switched.some((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1'), false);
});

test('skill studio gates activation on reviewer, confirms retirement, and sends the fresh revision', async () => {
  const { calls, harness, host, tree } = await openSkillStudio();
  let current = tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'activate'); assert.ok(current); assert.equal(current.props.disabled, true, 'no reviewer means no approval');
  let retire = tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'retire'); retire.props.onClick(); let confirmTree = harness.renderChild(host); assert.ok(confirmTree.some((n) => n.props && n.props['data-engram-skill-confirm'] === 'retire')); assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'first retirement click only asks for confirmation');
  const cancel = confirmTree.find((n) => n.type === 'button' && n.children.join('') === 'Cancel'); assert.ok(cancel); cancel.props.onClick(); let cleared = harness.renderChild(host); assert.equal(cleared.some((n) => n.props && n.props['data-engram-skill-confirm']), false);
  const reviewer = cleared.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined); assert.ok(reviewer); reviewer.props.onChange({ target: { value: 'alice' } });
  const freshHost = harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(freshHost, 'parent re-renders and hands the session reviewer state to the studio'); let ready = harness.renderChild(freshHost); current = ready.find((n) => n.props && n.props['data-engram-skill-action'] === 'activate'); assert.equal(current.props.disabled, false); await current.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((c) => c.method === 'POST'); assert.ok(post); assert.deepEqual(JSON.parse(post.body), { action: 'skill.activate', input: { nodeId: 'auto-1', expectedRevision: 2, reviewer: 'alice' } });
});

test('skill studio revise is prefilled with the complete current skill and posts a full revision', async () => {
  const { calls, harness, host, tree } = await openSkillStudio();
  const revise = tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise'); assert.ok(revise); revise.props.onClick();
  let editor = harness.renderChild(host); const body = editor.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body'); assert.ok(body); assert.ok(body.props.value.includes('Rehearse the release path before shipping.'), 'existing body is prefilled, not an empty box');
  body.props.onChange({ target: { value: '## Purpose\nUpdated release rehearsal.' } }); editor = harness.renderChild(host);
  const submit = editor.find((n) => n.props && n.props['data-engram-skill-editor-submit'] === 'revise'); assert.ok(submit); assert.equal(submit.props.disabled, false); await submit.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((c) => c.method === 'POST'); assert.ok(post); const payload = JSON.parse(post.body); assert.equal(payload.action, 'skill.revise'); assert.equal(payload.input.nodeId, 'auto-1'); assert.equal(payload.input.expectedRevision, 2); assert.equal(payload.input.name, 'Release rehearsal'); assert.deepEqual(payload.input.tags, ['release', 'review']); assert.equal(payload.input.whenToUse, 'Use before every production release.'); assert.equal(payload.input.body, '## Purpose\nUpdated release rehearsal.'); assert.equal(payload.input.disableModelInvocation, false); assert.equal(payload.input.userInvocable, true);
});

test('skill studio manual draft starts from a template only after opening the secondary editor and posts typed fields', async () => {
  const { calls, harness, host, tree } = await openSkillStudio();
  assert.equal(tree.some((n) => n.props && n.props['data-engram-skill-editor']), false, 'manual form is not on the first screen');
  const open = tree.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined); assert.ok(open); open.props.onClick(); let editor = harness.renderChild(host); assert.ok(editor.some((n) => n.props && n.props['data-engram-skill-editor'] === 'create'));
  const template = editor.find((n) => n.props && n.props['data-engram-skill-template'] !== undefined); assert.ok(template); template.props.onClick(); editor = harness.renderChild(host);
  const field = (key) => editor.find((n) => n.props && n.props['data-engram-skill-editor-field'] === key); assert.equal(field('name').props.value, 'My workflow');
  field('name').props.onChange({ target: { value: '  Release checklist  ' } }); editor = harness.renderChild(host); field('tags').props.onChange({ target: { value: 'ops, release, ' } }); editor = harness.renderChild(host);
  const submit = editor.find((n) => n.props && n.props['data-engram-skill-editor-submit'] === 'create'); assert.ok(submit); assert.equal(submit.props.disabled, false); await submit.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((c) => c.method === 'POST'); assert.ok(post); const payload = JSON.parse(post.body); assert.equal(payload.action, 'skill.draft'); assert.equal(payload.input.name, 'Release checklist'); assert.equal(payload.input.description, 'A reusable workflow captured as an Engram skill.'); assert.equal(payload.input.whenToUse, 'When this workflow applies.'); assert.deepEqual(payload.input.tags, ['ops', 'release']); assert.equal(payload.input.disableModelInvocation, false); assert.equal(payload.input.userInvocable, true); assert.ok(payload.input.body.includes('## Steps'));
});

test('skill studio external section renders states read-only and sends the existing external actions', async () => {
  const { fx, calls, harness, host, tree } = await openSkillStudio();
  const externalTab = tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external'); externalTab.props.onClick(); let ext = harness.renderChild(host);
  assert.ok(ext.some((n) => n.props && n.props['data-engram-external-item'] === '0:a' && n.props['aria-pressed'] === 'true')); const serialized = JSON.stringify(ext); for (const status of ['disabled', 'active', 'ignored', 'shadowed', 'changed']) assert.ok(serialized.includes(status), 'external status shown: ' + status);
  assert.ok(ext.some((n) => n.props && n.props['data-engram-external-detail'] === '0:a'));
  const enable = ext.find((n) => n.props && n.props['data-engram-command'] === 'external.enable' && n.props['data-engram-external-id'] === '0:a'); assert.ok(enable); await enable.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((c) => c.method === 'POST'); assert.ok(post); assert.deepEqual(JSON.parse(post.body), { action: 'external.enable', input: { id: '0:a' } });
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
  assert.equal(states[4],null); assert.equal(states[2].status,'ok'); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=inbox')).length>=2);
  tree=render(); const outcome=byNode('exp-1').find(n=>n.props['data-engram-experience-action']==='outcome'); await outcome.props.onClick();
  tree=render(); assert.equal(tree.find(n=>n.props && n.props['data-engram-experience-form']).props['data-engram-experience-form'],'outcome');
  field('outcome','hurt'); field('note','  Broke staging  ');
  tree=render(); submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.recordOutcome'); assert.ok(submit); assert.equal(submit.props.disabled,false);
  await submit.props.onClick(); await new Promise(r=>setTimeout(r,0));
  posts=calls.filter(c=>c.url==='engram-api/command' && c.method==='POST').map(c=>JSON.parse(c.body));
  assert.deepEqual(posts[1],{action:'experience.recordOutcome',input:{nodeId:'exp-1',outcome:'hurt',note:'Broke staging'}});
  assert.equal(states[4],null); assert.equal(states[2].status,'ok');
  tree=render(); assert.equal(field('kind').props.value,'conversation'); field('kind','manual'); field('uri','  doc://runbook  '); field('title','  Runbook  ');
  tree=render(); submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.addSource'); assert.ok(submit); await submit.props.onClick(); await new Promise(r=>setTimeout(r,0));
  posts=calls.filter(c=>c.url==='engram-api/command' && c.method==='POST').map(c=>JSON.parse(c.body));
  assert.deepEqual(posts[2],{action:'experience.addSource',input:{kind:'manual',uri:'doc://runbook',title:'Runbook'}});
  assert.equal(JSON.stringify(states[5]),JSON.stringify({kind:'conversation',uri:'',title:''})); assert.equal(states[2].status,'ok');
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

function uiHarness(active, view, extra = {}, initialLocale = 'en') {
  const states = [active, { status: 'ready', view, error: null }]; const setters = []; const refs = []; const pending = []; const cleanups = []; let cursor = 0; let pageHooks = 0;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; if (!setters[i]) setters[i] = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }; return [states[i], setters[i]]; },
    useRef(initial) { const i = cursor++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
    useEffect(fn) { pending.push(fn); },
  };
  const { plugin, window: mockWindow } = loadModule(react, extra); const { ctx, regs, locale } = fakeCtx(initialLocale); plugin.apply(ctx); const page = regs.find((r) => r.owner === 'main').value.component;
  return { states, setters, refs, pending, react, page, window: mockWindow, locale,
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


async function settleStudio(harness, host) {
  harness.renderChild(host);
  harness.commit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return harness.renderChild(host);
}

async function mountSkillStudio(fx, fetchImpl, locale = 'en') {
  const harness = uiHarness('skill-manager', fx.view, { fetch: fetchImpl }, locale);
  const host = harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host);
  let tree = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0)); tree = harness.renderChild(host);
  return { harness, host, tree };
}

function skillStudioWriteFetch(fx, calls) {
  const base = skillStudioFetch(fx, calls); let seq = 0;
  const stamp = () => '2026-12-24T0' + (4 + (seq % 5)) + ':' + String(10 + seq).padStart(2, '0') + ':00.000Z';
  return async (url, options = {}) => {
    if (options.method !== 'POST') return base(url, options);
    calls.push({ url: String(url), method: 'POST', body: options.body });
    const payload = JSON.parse(options.body); const items = fx.view.data.items; const find = (id) => items.find((item) => item.id === id); const details = fx.details;
    if (payload.action === 'skill.draft') {
      seq += 1; const id = 'created-' + seq; const at = stamp();
      const item = { id, name: payload.input.name, description: payload.input.description, state: 'draft', revision: 1, tags: payload.input.tags || [], revHash: '9'.repeat(64), files: [], updatedAt: at, actions: ['activate', 'revise', 'retire'], origin: 'local' };
      items.push(item); fx.view.data.total = items.length;
      details[id] = { ...item, whenToUse: payload.input.whenToUse || null, disableModelInvocation: !!payload.input.disableModelInvocation, userInvocable: payload.input.userInvocable !== false, body: payload.input.body, markdown: payload.input.body, history: [{ revision: 1, state: 'draft', revHash: item.revHash, actor: 'skill-pack', reason: null, createdAt: at }], reviews: [], provenance: { origin: 'local' } };
      return { ok: true, status: 200, json: async () => ({ ok: true, result: item }) };
    }
    if (payload.action === 'skill.revise') {
      seq += 1; const item = find(payload.input.nodeId); if (!item) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'missing skill' }) };
      Object.assign(item, { name: payload.input.name, description: payload.input.description, state: 'draft', revision: item.revision + 1, tags: payload.input.tags || [], updatedAt: stamp() });
      const detail = details[item.id]; Object.assign(detail, { ...item, whenToUse: payload.input.whenToUse || null, body: payload.input.body, markdown: payload.input.body, disableModelInvocation: !!payload.input.disableModelInvocation, userInvocable: payload.input.userInvocable !== false });
      detail.history = [...(detail.history || []), { revision: item.revision, state: 'draft', revHash: '8'.repeat(64), actor: 'skill-pack', reason: null, createdAt: item.updatedAt }];
      return { ok: true, status: 200, json: async () => ({ ok: true, result: item }) };
    }
    const verb = String(payload.action).split('.')[1];
    if (['activate', 'deprecate', 'retire', 'restore'].includes(verb)) {
      seq += 1; const item = find(payload.input.nodeId); if (!item) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'missing skill' }) };
      const next = verb === 'activate' ? 'active' : verb === 'restore' ? 'draft' : verb === 'deprecate' ? 'deprecated' : 'retired';
      item.state = next; item.revision += 1; item.updatedAt = stamp();
      const detail = details[item.id]; detail.state = next; detail.revision = item.revision; detail.updatedAt = item.updatedAt;
      detail.history = [...(detail.history || []), { revision: item.revision, state: next, revHash: detail.revHash, actor: 'skill-pack', reason: null, createdAt: item.updatedAt }];
      if (verb === 'restore') item.state = 'draft';
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: item.id, state: next, revision: item.revision } }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
}

test('skill studio shows the body error with retry and blocks approval and revision until the document is ready', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  fx.details['auto-1'] = { ...fx.details['auto-1'], body: undefined, markdown: undefined, bodyError: 'SKILL_BODY_UNAVAILABLE' };
  const harness = uiHarness('skill-manager', fx.view, { fetch: skillStudioFetch(fx, calls) });
  const host = harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host);
  let tree = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0)); tree = harness.renderChild(host);
  const errorNotice = tree.find((n) => n.props && n.props['data-engram-skill-body-error'] !== undefined); assert.ok(errorNotice, 'the unusable body is announced instead of rendering a blank document');
  assert.match(JSON.stringify(errorNotice), /empty or unavailable/i);
  assert.ok(walk(errorNotice).some((n) => n.props && n.props['data-engram-skill-body-retry'] !== undefined), 'the error offers a retry action');
  assert.equal(tree.some((n) => n.props && n.props['data-engram-skill-doc'] !== undefined), false, 'no blank document is presented as reviewable');
  for (const verb of ['activate', 'revise', 'retire']) { const button = tree.find((n) => n.props && n.props['data-engram-skill-action'] === verb); assert.ok(button, verb); assert.equal(button.props.disabled, true, verb + ' is disabled while the body is unavailable'); }
  fx.details['auto-1'] = skillStudioFixtures().details['auto-1'];
  await tree.find((n) => n.props && n.props['data-engram-skill-body-retry'] !== undefined).props.onClick();
  tree = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0)); tree = harness.renderChild(host);
  assert.equal(tree.some((n) => n.props && n.props['data-engram-skill-body-error'] !== undefined), false, 'retry clears the error after the document is readable');
  const doc = tree.find((n) => n.props && n.props['data-engram-skill-doc'] !== undefined); assert.ok(doc); assert.match(JSON.stringify(doc), /Rehearse the release path/);
  assert.equal(tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise').props.disabled, false, 'revision opens again once the body is ready');
  assert.equal(tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'activate').props.disabled, true, 'approval still requires a reviewer');
  fx.details['manual-1'] = { ...fx.details['manual-1'], body: 42, markdown: undefined }; delete fx.details['manual-1'].bodyError;
  tree.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1').props.onClick();
  tree = await settleStudio(harness, host);
  assert.ok(tree.find((n) => n.props && n.props['data-engram-skill-body-error'] !== undefined), 'a non-string body is treated as unavailable');
  assert.equal(tree.some((n) => n.props && n.props['data-engram-skill-doc'] !== undefined), false);
});

test('inbox skill drafts never expose skill commands and only link into the skill studio review', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const inboxView = { enabled: true, view: 'inbox', data: { total: 1, items: [{ id: 'auto-1', typeId: 'skill.entry', state: 'draft', revision: 2, title: 'Release rehearsal', name: 'Release rehearsal', excerpt: 'Rehearse a release path before shipping', updatedAt: '2026-12-24T02:20:00.000Z', actions: ['activate', 'retire', 'revise'] }], experience: { total: 0, items: [], sources: [] } } };
  const fetch = async (url, options = {}) => {
    const target = String(url); calls.push({ url: target, method: options.method || 'GET' });
    if (target.includes('name=inbox')) return { ok: true, status: 200, json: async () => ({ ok: true, view: inboxView }) };
    if (target.includes('nodeId=')) return { ok: true, status: 200, json: async () => ({ ok: true, view: { ...fx.view, data: { ...fx.view.data, detail: fx.details['auto-1'] } } }) };
    if (target.includes('name=skill-manager')) return { ok: true, status: 200, json: async () => ({ ok: true, view: fx.view }) };
    throw new Error('unexpected ' + target);
  };
  const harness = uiHarness('inbox', inboxView, { fetch }); let tree = harness.renderPage();
  assert.equal(tree.some((n) => n.props && typeof n.props['data-engram-command'] === 'string' && n.props['data-engram-command'].startsWith('skill.')), false, 'the inbox never renders a skill command even if an old DTO still lists skill actions');
  const hint = tree.find((n) => n.props && n.props['data-engram-skill-review-hint'] === 'auto-1'); assert.ok(hint); assert.match(JSON.stringify(hint), /reviewed in Skills/);
  const go = tree.find((n) => n.props && n.props['data-engram-goto-skill-review'] === 'auto-1'); assert.ok(go, 'the inbox offers a jump to the skill studio');
  go.props.onClick();
  assert.equal(harness.states[0], 'skill-manager'); assert.equal(harness.states[7], 'auto-1', 'the clicked draft becomes the studio focus');
  harness.states[1] = { status: 'ready', view: fx.view, error: null }; tree = harness.renderPage();
  const host = tree.find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host); assert.equal(host.props.focusId, 'auto-1');
  let studio = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0)); studio = harness.renderChild(host);
  const row = studio.find((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1'); assert.ok(row); assert.equal(row.props['aria-pressed'], 'true', 'the linked draft is preselected');
  assert.equal(studio.some((n) => n.props && (n.props['data-engram-revise-form'] !== undefined || n.props['data-engram-skill-draft-form'] !== undefined || n.props['data-engram-external-items'] !== undefined)), false, 'legacy revise forms and dead external/new-skill blocks are gone');
});

test('skill studio selects the freshly created draft after skill.draft returns its node id', async () => {
  const fx = skillStudioFixtures(); const calls = []; const fetchImpl = skillStudioWriteFetch(fx, calls);
  const { harness, host } = await mountSkillStudio(fx, fetchImpl);
  let tree = harness.renderChild(host); tree.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); tree = harness.renderChild(host);
  tree.find((n) => n.props && n.props['data-engram-skill-template'] !== undefined).props.onClick(); tree = harness.renderChild(host);
  tree.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.onChange({ target: { value: 'Fresh manual draft' } }); tree = harness.renderChild(host);
  const submit = tree.find((n) => n.props && n.props['data-engram-skill-editor-submit'] === 'create'); assert.ok(submit); assert.equal(submit.props.disabled, false);
  await submit.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((c) => c.method === 'POST'); assert.ok(post); assert.equal(JSON.parse(post.body).action, 'skill.draft');
  const after = harness.renderChild(host);
  const draftTab = after.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts'); assert.equal(draftTab.props['aria-selected'], 'true');
  const created = after.find((n) => n.props && typeof n.props['data-engram-skill-row'] === 'string' && n.props['data-engram-skill-row'].startsWith('created-'));
  assert.ok(created, 'the created draft is visible in the draft list'); assert.equal(created.props['aria-pressed'], 'true', 'the created draft stays selected instead of jumping to an older auto draft');
  assert.match(JSON.stringify(created), /Fresh manual draft/);
});

test('skill studio revise of an active skill returns to drafts with the revised item still selected', async () => {
  const fx = skillStudioFixtures(); const calls = []; const fetchImpl = skillStudioWriteFetch(fx, calls);
  const { harness, host } = await mountSkillStudio(fx, fetchImpl);
  let outer = harness.renderPage(); let freshHost = outer.find((n) => n.type && n.type.name === 'SkillStudioPanel'); let tree = harness.renderChild(freshHost);
  const activeFilter = tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'active'); assert.ok(activeFilter); activeFilter.props.onClick();
  freshHost = harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel');
  tree = await settleStudio(harness, freshHost);
  assert.equal(tree.find((n) => n.props && n.props['data-engram-skill-row'] === 'active-1').props['aria-pressed'], 'true');
  tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise').props.onClick();
  let editor = harness.renderChild(freshHost); const descriptionField = editor.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'description'); assert.equal(descriptionField.props.value, 'Review stale facts every morning', 'the editor is prefilled from the active item, not the previously selected draft'); const body = editor.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body');
  body.props.onChange({ target: { value: '## Review\nUpdated active body.' } }); editor = harness.renderChild(freshHost);
  await editor.find((n) => n.props && n.props['data-engram-skill-editor-submit'] === 'revise').props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((c) => c.method === 'POST'); assert.ok(post); assert.equal(JSON.parse(post.body).action, 'skill.revise');
  const after = harness.renderChild(freshHost);
  assert.equal(after.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true', 'revision moves the UI back to drafts');
  const row = after.find((n) => n.props && n.props['data-engram-skill-row'] === 'active-1'); assert.ok(row); assert.equal(row.props['aria-pressed'], 'true', 'the revised skill stays selected after returning to draft');
});

test('skill studio follows the operated item across modes and refetches the view after a command', async () => {
  const fx = skillStudioFixtures(); const calls = []; const fetchImpl = skillStudioWriteFetch(fx, calls);
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined).props.onChange({ target: { value: 'alice' } });
  const freshHost = harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(freshHost);
  let ready = harness.renderChild(freshHost); const reviewerInput = ready.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined); assert.equal(reviewerInput.props.value, 'alice');
  const listCallsBefore = calls.filter((c) => c.method === 'GET' && c.url.includes('name=skill-manager') && !c.url.includes('nodeId=')).length;
  const activate = ready.find((n) => n.props && n.props['data-engram-skill-action'] === 'activate'); assert.ok(activate); assert.equal(activate.props.disabled, false);
  await activate.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(calls.some((c) => c.method === 'POST' && JSON.parse(c.body).action === 'skill.activate'));
  assert.ok(calls.filter((c) => c.method === 'GET' && c.url.includes('name=skill-manager') && !c.url.includes('nodeId=')).length >= listCallsBefore + 1, 'the list view is refetched after the command');
  const after = harness.renderChild(freshHost);
  assert.equal(after.find((n) => n.props && n.props['data-engram-skill-filter'] === 'active').props['aria-selected'], 'true', 'the activated skill is shown in the active list');
  const auto = after.find((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1'); assert.ok(auto); assert.equal(auto.props['aria-pressed'], 'true');
});

test('skill studio confirms before discarding unsaved edits on row switches, mode switches and opening another editor', async () => {
  const { harness, host, tree } = await openSkillStudio();
  tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise').props.onClick();
  let t = harness.renderChild(host); const body = t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body'); assert.ok(body);
  body.props.onChange({ target: { value: '## Draft\nUnsaved edit' } }); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor'] === 'revise').props['data-engram-skill-editor-dirty'], 'true');
  t.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1').props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined).props['data-engram-skill-discard-confirm'], 'row');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1').props['aria-pressed'], 'true', 'the row does not change before confirmation');
  t.find((n) => n.props && n.props['data-engram-skill-discard-no'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined), false); assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body').props.value, '## Draft\nUnsaved edit');
  t.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1').props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false); assert.equal(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1').props['aria-pressed'], 'true', 'the row switch completes after discarding');
  t.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.onChange({ target: { value: 'Unsaved create' } }); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'active').props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined).props['data-engram-skill-discard-confirm'], 'mode');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Unsaved create');
  t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'active').props['aria-selected'], 'true', 'the mode switch completes after discarding');
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false);
  t = await settleStudio(harness, host);
  t.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.onChange({ target: { value: 'Unsaved create' } }); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined).props['data-engram-skill-discard-confirm'], 'new');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Unsaved create', 'opening another editor does not silently replace the dirty draft');
  t.find((n) => n.props && n.props['data-engram-skill-discard-no'] !== undefined).props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise').props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined).props['data-engram-skill-discard-confirm'], 'revise');
  t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor'] !== undefined).props['data-engram-skill-editor'], 'revise'); assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Daily review', 'the revised editor opens for the active item after the guard is accepted');
});

test('skill studio locks row and mode selection while busy', async () => {
  const { harness, host } = await openSkillStudio();
  const busyHost = { ...host, props: { ...host.props, busy: true } };
  const before = harness.renderChild(busyHost);
  const manual = before.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1'); assert.ok(manual); assert.equal(manual.props.disabled, true);
  manual.props.onClick();
  const activeTab = before.find((n) => n.props && n.props['data-engram-skill-filter'] === 'active'); assert.equal(activeTab.props.disabled, true); activeTab.props.onClick();
  const after = harness.renderChild(busyHost);
  assert.equal(after.find((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1').props['aria-pressed'], 'true', 'selection is locked while busy');
  assert.equal(after.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true', 'mode is locked while busy');
  assert.equal(after.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false);
});

test('skill studio reviewer is explicit session state shared with the inbox', async () => {
  const { harness, host, tree } = await openSkillStudio();
  tree.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined).props.onChange({ target: { value: 'alice' } });
  const host2 = harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host2);
  let t = harness.renderChild(host2); const input = t.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined); assert.equal(input.props.value, 'alice');
  const label = t.find((n) => n.type === 'label' && walk(n).some((c) => c.props && c.props['data-engram-reviewer'] !== undefined)); assert.ok(label); assert.match(JSON.stringify(label), /kept for this session/);
  t.find((n) => n.props && n.props['data-engram-skill-row'] === 'manual-1').props.onClick(); t = await settleStudio(harness, host2);
  assert.equal(t.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined).props.value, 'alice', 'session reviewer persists across items by design');
  const outer = harness.renderPage(); const inboxTab = outer.find((n) => n.props && n.props.role === 'tab' && n.children.join('') === 'Inbox'); assert.ok(inboxTab); inboxTab.props.onClick();
  assert.equal(harness.states[0], 'inbox'); assert.equal(harness.states[7], null, 'manual tab switches clear the inbox focus target');
  const page = harness.renderPage(); const inboxReviewer = page.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined); assert.ok(inboxReviewer); assert.equal(inboxReviewer.props.value, 'alice', 'the inbox sees the same session reviewer');
  const inboxLabel = page.find((n) => n.type === 'label' && walk(n).some((c) => c.props && c.props['data-engram-reviewer'] !== undefined)); assert.ok(inboxLabel); assert.match(JSON.stringify(inboxLabel), /kept for this session/);
});

test('skill studio header distinguishes first capture from later manual revisions, renders history and uses the empty reviews copy', async () => {
  const fx = skillStudioFixtures();
  fx.details['auto-1'].history = [
    { revision: 1, state: 'draft', revHash: 'a'.repeat(64), actor: 'sleep-runtime', reason: 'sleep:batch-7', createdAt: '2026-12-24T02:15:00.000Z' },
    { revision: 2, state: 'active', revHash: 'a'.repeat(64), actor: 'alice', reason: 'approved', createdAt: '2026-12-24T02:16:00.000Z' },
    { revision: 3, state: 'draft', revHash: '9'.repeat(64), actor: 'skill-pack', reason: null, createdAt: '2026-12-24T02:30:00.000Z' },
  ];
  fx.details['auto-1'].reviews = [];
  const calls = []; const { tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  const detail = tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.ok(detail);
  const header = walk(detail).find((n) => n.type === 'header'); assert.ok(header);
  const summary = walk(header).find((n) => n.props && n.props['data-engram-skill-origin-summary'] !== undefined); assert.ok(summary, 'the provenance summary is visible in the review header');
  const summaryText = JSON.stringify(summary);
  assert.match(summaryText, /First captured by sleep review/); assert.match(summaryText, /session-42/); assert.match(summaryText, /batch-7/); assert.match(summaryText, /Latest manual revision #3/);
  const history = walk(detail).find((n) => n.props && n.props['data-engram-skill-history'] !== undefined); assert.ok(history);
  const histText = JSON.stringify(history); for (const expected of ['#3', '#2', '#1', 'skill-pack', 'sleep-runtime', 'sleep:batch-7', 'alice']) assert.ok(histText.includes(expected), 'history renders ' + expected);
  assert.ok(histText.indexOf('#3') < histText.indexOf('#1'), 'history is shown newest first');
  const reviews = walk(detail).find((n) => n.props && n.props['data-engram-skill-reviews'] !== undefined); assert.ok(reviews); assert.match(JSON.stringify(reviews), /No reviews recorded yet/);
  const source = walk(detail).find((n) => n.props && n.props['data-engram-skill-source'] !== undefined); assert.ok(source); assert.ok(JSON.stringify(source).includes('session-42'));
});

test('skill studio shows unknown provenance as unknown instead of claiming a local manual source', async () => {
  const fx = skillStudioFixtures(); fx.details['auto-1'].provenance = { origin: 'unknown' };
  const calls = []; const { tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  const detail = tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.ok(detail); const text = JSON.stringify(detail);
  assert.match(text, /Unknown source/); assert.match(text, /First origin unknown/); assert.match(text, /Origin could not be determined/);
  assert.equal(text.includes('Manual / local'), false); assert.equal(text.includes('Created locally'), false, 'unknown is never relabelled as local');
});

test('skill document renderer renders ordered lists and inline code instead of raw Markdown', async () => {
  const fx = skillStudioFixtures();
  fx.details['auto-1'].body = '## Runbook\n1. Call `engram_read` first.\n2. Then open `engram_open`.\n\n- Bullet with `inline`\n';
  const calls = []; const { tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  const doc = tree.find((n) => n.props && n.props['data-engram-skill-doc'] !== undefined); assert.ok(doc);
  const ol = walk(doc).find((n) => n.type === 'ol'); assert.ok(ol, 'ordered list becomes an ol element'); assert.equal(ol.props.start, 1);
  const codes = walk(doc).filter((n) => n.type === 'code').map((n) => n.children.join('')); assert.deepEqual(codes, ['engram_read', 'engram_open', 'inline']);
  const docText = JSON.stringify(doc);
  assert.equal(docText.includes('`'), false, 'inline code backticks are not exposed raw'); assert.equal(/1\. Call/.test(docText), false, 'ordered list markers are not exposed raw');
});

test('skill studio external states expose the action matrix and localize status labels in Chinese', async () => {
  const en = await openSkillStudio();
  en.tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external').props.onClick(); let ext = en.harness.renderChild(en.host);
  const expected = { '0:a': ['external.ignore', 'external.enable'], '0:b': ['external.ignore', 'external.disable', 'external.fork'], '0:c': ['external.restore'], '0:d': ['external.ignore', 'external.disable', 'external.prefer'], '0:e': ['external.ignore', 'external.disable', 'external.acceptChanges'] };
  for (const id of Object.keys(expected)) {
    ext.find((n) => n.props && n.props['data-engram-external-item'] === id && n.type === 'button').props.onClick(); ext = en.harness.renderChild(en.host);
    const detail = ext.find((n) => n.props && n.props['data-engram-external-detail'] === id); assert.ok(detail, 'detail for ' + id);
    const commands = walk(detail).filter((n) => n.props && n.props['data-engram-command'] && n.props['data-engram-external-id'] === id).map((n) => n.props['data-engram-command']);
    assert.deepEqual(commands, expected[id], 'action matrix for ' + id);
  }
  const text = JSON.stringify(ext); for (const label of ['Disabled', 'Active', 'Ignored', 'Shadowed', 'Changed']) assert.ok(text.includes(label), 'localized label ' + label);
  const accept = ext.find((n) => n.props && n.props['data-engram-command'] === 'external.acceptChanges' && n.props['data-engram-external-id'] === '0:e'); assert.ok(accept); await accept.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = en.calls.filter((c) => c.method === 'POST').pop(); assert.ok(post); assert.deepEqual(JSON.parse(post.body), { action: 'external.acceptChanges', input: {} });
  const zh = await openSkillStudio({ locale: 'zh' }); zh.tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external').props.onClick(); const zhExt = zh.harness.renderChild(zh.host); const zhText = JSON.stringify(zhExt);
  for (const label of ['已禁用', '生效中', '已忽略', '被遮蔽', '上游已变更', '别名', '状态']) assert.ok(zhText.includes(label), 'Chinese external label ' + label);
});

test('skill studio styles keep the action bar opaque and non-sticky and never use sub-12px text', () => {
  const react = { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(v) { return [v, () => {}]; } };
  const { plugin } = loadModule(react); const { ctx, regs } = fakeCtx(); plugin.apply(ctx); const byOwner = Object.fromEntries(regs.map((r) => [r.owner, r.value]));
  const tree = walk(byOwner.main.component()); const css = tree.find((n) => n.type === 'style').children.join('');
  for (const block of css.match(/\.ew-[^{}]*\{[^}]*\}/g) || []) { const m = block.match(/font-size:\s*(\d+)px/); if (m) assert.ok(Number(m[1]) >= 12, 'workbench text must stay at least 12px: ' + block.slice(0, 120)); }
  const actionBlocks = css.match(/\.ew-actionbar\s*\{[^}]*\}/g) || []; assert.ok(actionBlocks.length >= 1);
  for (const block of actionBlocks) { assert.equal(/position:\s*sticky/.test(block), false, 'the action bar never floats over content'); assert.equal(/backdrop-filter/.test(block), false); }
  assert.ok(/\.ew-actionbar\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-1\)/.test(css), 'the action bar is opaque');
  assert.equal(/\.ew-confirmer\s*\{[^}]*position:\s*sticky/.test(css), false, 'the confirmation notice does not overlap the action bar');
});
