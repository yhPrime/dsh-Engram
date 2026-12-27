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
function text(node) { if (node === null || node === undefined || node === false || node === true) return ''; if (typeof node === 'string' || typeof node === 'number') return String(node); if (Array.isArray(node)) return node.map(text).join(''); if (typeof node === 'object') return text(node.children ?? []); return ''; }

test('client factory registers sidebar entry and same-id main panel through slots', () => {
  const react = { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(v) { return [v, () => {}]; } };
  const { definition, plugin } = loadModule(react); assert.equal(definition.id, 'dsh-engram'); assert.deepEqual([...plugin.inject], ['slots', 'locale']); const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
  assert.equal(regs.length, 3); const byOwner = Object.fromEntries(regs.map((r) => [r.owner, r.value]));
  assert.deepEqual(Object.keys(byOwner).sort(), ['main', 'shell.overlay', 'sidebar.panellist']);
  assert.equal(byOwner.main.opts.name, 'main'); assert.equal(byOwner.main.opts.key, 'engram'); assert.equal(typeof byOwner.main.component, 'function');
  assert.equal(byOwner['sidebar.panellist'].opts.name, 'sidebar.panellist'); assert.equal(byOwner['sidebar.panellist'].opts.id, 'engram'); assert.equal(byOwner['sidebar.panellist'].opts.order, 90); assert.equal(byOwner['sidebar.panellist'].opts.label, 'Engram'); assert.equal(typeof byOwner['sidebar.panellist'].component, 'function');
  assert.equal(byOwner['shell.overlay'].opts.name, 'shell.overlay'); assert.equal(byOwner['shell.overlay'].opts.id, 'engram.star-overlay'); assert.equal(byOwner['shell.overlay'].opts.order, 40); assert.equal(typeof byOwner['shell.overlay'].component, 'function');
  const icon = byOwner['sidebar.panellist'].component(); assert.equal(icon.type, 'svg'); assert.equal(icon.props.viewBox, '0 0 16 16');
  assert.deepEqual(icon.children.map((child) => child.type), ['path', 'path', 'circle'], 'sidebar uses the legacy Engram spiral mark instead of a text E');
  assert.equal(icon.children[0].props.d, 'M8 2.6A5.4 5.4 0 1 1 3.07 10.7'); assert.equal(icon.children[1].props.d, 'M8 5.2A2.8 2.8 0 1 1 5.44 9.4');
  assert.equal(icon.children[2].props.fill, 'currentColor');
  const page = byOwner.main.component(); const tree = walk(page); const tabs = tree.filter((n) => n.props && n.props.role === 'tab'); assert.equal(tabs.length, 6); assert.deepEqual(tabs.map((t) => text(t)), ['Overview','Knowledge map','Inbox','Skills','Runtime trace','Controls']); assert.ok(tree.some((n) => n.props && n.props.role === 'tabpanel'));
});


test('client fetches host View JSON for the active tab and stores its result', async () => {
  const states=[]; const setters=[]; let cursor=0; const calls=[];
  const useState=(initial)=>{ const i=cursor++; if(!(i in states)) states[i]=initial; if(!setters[i]) setters[i]=(v)=>{ states[i]=typeof v==='function'?v(states[i]):v; }; return [states[i],setters[i]]; };
  const react={ createElement(type,props,...children){return {type,props:props??{},children};}, useState, useEffect(fn){ return fn(); } };
  const fetch=async (url)=>{ calls.push(url); return { ok:true, status:200, json:async()=>({ok:true,view:{marker:'hello-from-host'}}) }; };
  const { plugin }=loadModule(react,{fetch}); const {ctx,regs}=fakeCtx(); plugin.apply(ctx); const byOwner=Object.fromEntries(regs.map(r=>[r.owner,r.value]));
  cursor=0; byOwner.main.component(); await new Promise(r=>setTimeout(r,0)); await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(calls,['engram-api/view?name=home'], 'the initial workbench must be the lightweight home overview before any star-map request'); assert.equal(states[1].status,'ready'); assert.deepEqual(states[1].view,{marker:'hello-from-host'});
});
test('controls tab renders default, dependencies and effect metadata; the requested toggle posts setEnabled and reloads View', async () => {
  const calls=[]; let toggleValue=null;
  const switches=[{id:'ui.star-map.labels',title:'Labels',owner:'ui-shell',default:false,enabled:false,override:null,dependsOn:['ui.star-map'],effect:{frontend:'controls.ui.star-map.labels',backend:'ui.star-map.labels.enabled'}},{id:'ui.star-map',title:'Star map',owner:'ui-shell',default:true,enabled:true,override:null,dependsOn:[],effect:{frontend:'controls.ui.star-map',backend:'ui.star-map.enabled'}}];
  const controlsView={enabled:true,view:'controls',data:{generatedAt:'2026-12-24T04:00:00.000Z',enabled:1,disabled:1,switches}};
  const fetch=async (url,opts={})=>{ calls.push({url:String(url),method:opts.method||'GET',body:opts.body}); if(String(url).startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view:controlsView})}; if(url==='engram-api/command'){ toggleValue=JSON.parse(opts.body).input.enabled; switches[0].override=toggleValue; switches[0].enabled=toggleValue; return {ok:true,status:200,json:async()=>({ok:true,result:{}})};} throw new Error('unexpected '+url); };
  const harness=uiHarness('controls',controlsView,{fetch}); const root=harness.renderPage(); assert.equal(root.some(n=>n.type&&n.type.name==='ControlsPanel'),true);
  const host=root.find(n=>n.type&&n.type.name==='ControlsPanel'); let tree=harness.renderChild(host);
  let row=tree.find(n=>n.props && n.props['data-engram-switch']==='ui.star-map.labels'); assert.ok(row);
  const rowText=JSON.stringify(row); assert.match(rowText,/Default: off/); assert.match(rowText,/Not overridden/); assert.match(rowText,/controls\.ui\.star-map\.labels/); assert.match(rowText,/ui\.star-map\.labels\.enabled/); assert.match(rowText,/ui\.star-map · active/); assert.equal(row.props['data-engram-switch-state'],'offDefault');
  let btn=walk(row).find(n=>n.props && n.props['data-engram-command']==='controls.setEnabled:ui.star-map.labels'); assert.ok(btn); assert.equal(btn.props.role,'switch'); assert.equal(btn.props['aria-checked'],'false');
  await btn.props.onClick(); await new Promise(r=>setTimeout(r,0));
  assert.equal(toggleValue,true); const post=calls.find(c=>c.url==='engram-api/command'); assert.ok(post); assert.equal(post.method,'POST'); assert.deepEqual(JSON.parse(post.body),{action:'controls.setEnabled',input:{id:'ui.star-map.labels',enabled:true}}); assert.equal(harness.states[2].status,'ok'); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=controls')).length>=1);
  tree=harness.renderChild(host); row=tree.find(n=>n.props && n.props['data-engram-switch']==='ui.star-map.labels'); assert.equal(row.props['data-engram-switch-state'],'active'); assert.match(JSON.stringify(row),/Override: on/);
  const clear=walk(row).find(n=>n.props && n.props['data-engram-command']==='controls.clearOverride:ui.star-map.labels'); assert.ok(clear); await clear.props.onClick(); await new Promise(r=>setTimeout(r,0)); assert.equal(calls.filter(c=>c.url==='engram-api/command').length,2); assert.equal(JSON.parse(calls.filter(c=>c.url==='engram-api/command')[1].body).action,'controls.clearOverride');
});

test('inbox detail shows excerpt, theme and updatedAt, gates memory.promote on reviewer, and sends nodeId/revision/reviewer', async () => {
  const calls=[];
  const inbox={enabled:true,view:'inbox',data:{generatedAt:'2026-12-24T04:00:00.000Z',total:1,items:[{id:'m-1',typeId:'memory.fact',state:'candidate',revision:7,title:'Candidate memory',theme:'ops',excerpt:'Use the rollback checklist before shipping.',updatedAt:'2026-12-23T12:00:00.000Z',actions:['promote','reject']}],experience:{total:0,items:[],sources:[]}}};
  const fetch=async (url,opts={})=>{ calls.push({url:String(url),method:opts.method||'GET',body:opts.body}); if(String(url).startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view:inbox})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const harness=uiHarness('inbox',inbox,{fetch}); const root=harness.renderPage(); const host=root.find(n=>n.type&&n.type.name==='InboxPanel'); assert.ok(host,'the inbox tab mounts the new InboxPanel');
  let tree=harness.renderChild(host); const detail=tree.find(n=>n.props && n.props['data-engram-inbox-detail']==='m-1'); assert.ok(detail);
  const detailText=JSON.stringify(detail); assert.ok(detailText.includes('Use the rollback checklist before shipping.'),'excerpt is rendered'); assert.ok(detailText.includes('ops'),'theme is rendered'); assert.ok(detailText.includes('2026') || /Dec|12月/.test(detailText),'updatedAt is localized');
  let btn=tree.find(n=>n.props && n.props['data-engram-command']==='memory.promote'); assert.ok(btn); assert.equal(btn.props.disabled,true);
  const reject=tree.find(n=>n.props && n.props['data-engram-command']==='memory.reject'); assert.equal(reject.props.disabled,true);
  let input=tree.find(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-reviewer')); assert.ok(input); input.props.onChange({target:{value:'alice'}}); tree=harness.renderChild(harness.renderPage().find(n=>n.type&&n.type.name==='InboxPanel')); btn=tree.find(n=>n.props && n.props['data-engram-command']==='memory.promote'); assert.equal(btn.props.disabled,false);
  await btn.props.onClick(); await new Promise(r=>setTimeout(r,0));
  const post=calls.find(c=>c.url==='engram-api/command'); assert.ok(post); assert.deepEqual(JSON.parse(post.body),{action:'memory.promote',input:{nodeId:'m-1',expectedRevision:7,reviewer:'alice'}}); assert.equal(harness.states[2].status,'ok'); assert.equal(harness.states[3],'alice','the reviewer stays in shared session state');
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
  assert.ok(serialized.includes('session-42') && serialized.includes('batch-7'), 'sleep provenance is visible in the header summary');
  const recordsTab = tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records'); assert.ok(recordsTab); recordsTab.props.onClick(); const recordsTree = harness.renderChild(host); const recordsDetail = recordsTree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.ok(JSON.stringify(recordsDetail).includes('previous-reviewer') && JSON.stringify(recordsDetail).includes('kept history'), 'review history is visible in the records subpage');
  assert.ok(tree.some((n) => n.props && n.props['data-engram-skill-action'] === 'activate'));
  // M7.2b2 batch queue in drafts mode: pending counts, per-draft checkbox, one reviewer gate, confirmation summary and cancel with zero POST.
  const batchHost = () => harness.renderChild(harness.renderPage().find((n) => n.type && n.type.name === 'SkillStudioPanel'));
  let batchTree = batchHost();
  const batchSection = batchTree.find((n) => n.props && n.props['data-engram-skill-batch'] === '1'); assert.ok(batchSection);
  assert.equal(batchSection.props['data-engram-skill-batch-pending'], '2'); assert.equal(batchSection.props['data-engram-skill-batch-stale'], '0');
  assert.match(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-stats'] !== undefined).children.join(''), /Pending 2 .* Stale 0/);
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-action'] === 'activate').props.disabled, true);
  batchTree.find((n) => n.props && n.props['data-engram-skill-batch-check'] === 'auto-1').props.onChange({ target: { checked: true } }); batchTree = batchHost();
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-check'] === 'auto-1').props.checked, true);
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-action'] === 'activate').props.disabled, true, 'empty reviewer keeps batch activate disabled');
  batchTree.find((n) => n.props && n.props['data-engram-skill-batch-reviewer'] !== undefined).props.onChange({ target: { value: 'alice' } }); batchTree = batchHost();
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-action'] === 'activate').props.disabled, false);
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-action'] === 'retire').props.disabled, true, 'retire needs a reason');
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-action'] === 'label').props.disabled, true, 'label needs tags');
  batchTree.find((n) => n.props && n.props['data-engram-skill-batch-action'] === 'activate').props.onClick(); batchTree = batchHost();
  const batchConfirm = batchTree.find((n) => n.props && n.props['data-engram-skill-batch-confirm'] === 'activate'); assert.ok(batchConfirm);
  assert.equal(batchConfirm.props['data-engram-skill-batch-confirm-count'], '1');
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-confirm-item'] === 'auto-1').props['data-revision'], '2');
  assert.equal(batchTree.find((n) => n.props && n.props['data-engram-skill-batch-confirm-item'] === 'auto-1').props['data-revhash'], 'a'.repeat(64));
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'opening the confirmation summary posts nothing');
  batchTree.find((n) => n.props && n.props['data-engram-skill-batch-confirm-cancel'] !== undefined).props.onClick(); batchTree = batchHost();
  assert.equal(batchTree.some((n) => n.props && n.props['data-engram-skill-batch-confirm']), false); assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'cancel posts nothing');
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
  for (const key of ["tree.summaryLabel","tree.tagsEmpty","tree.untyped","inbox.noSourceTitle","inbox.readonlyHint","inbox.detailTitle","inbox.feedback.note","inbox.skill.eyebrow","trace.eventId","trace.runId","trace.noFiltered"]) { assert.equal(Object.prototype.hasOwnProperty.call(table.en, key), false, 'removed unused English key ' + key); assert.equal(Object.prototype.hasOwnProperty.call(table.zh, key), false, 'removed unused Chinese key ' + key); }
  assert.ok(Object.values(table.en).every((value) => typeof value === 'string' && value.length > 0));
  assert.ok(Object.values(table.zh).every((value) => typeof value === 'string' && value.length > 0));
  assert.strictEqual(locale.bind('engram'), locale.bind('engram'));
  const byOwner = Object.fromEntries(regs.map((r) => [r.owner, r.value])); const page = byOwner.main.component;
  const labels = (tree) => tree.filter((n) => n.props && n.props.role === 'tab').map((t) => text(t));
  let tree = walk(page());
  assert.deepEqual(labels(tree), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.equal(tree.find((n) => n.type === 'p').children.join(''), 'Host-connected workbench shell.');
  assert.equal(subscribed, 2, 'page subscribes to the locale and the star overlay store'); assert.equal(unsubscribed, 2);
  locale.setLocale('zh');
  tree = walk(page());
  assert.deepEqual(labels(tree), ['概览', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  assert.equal(tree.find((n) => n.type === 'p').children.join(''), '已连接宿主的 Engram 工作台。');
  assert.equal(locale.getSnapshot().active, 'zh'); assert.equal(locale.getSnapshot().revision, 2);
  assert.equal(locale.bind('engram')('command.failed', { error: 'boom' }), '命令失败：boom');
  locale.setLocale('ja');
  tree = walk(page());
  assert.deepEqual(labels(tree), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  effects[0]();
  locale.setLocale('zh');
  tree = walk(page());
  assert.deepEqual(labels(tree), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.equal(tree.find((n) => n.type === 'p').children.join(''), 'Host-connected workbench shell.');
  const beforeReapply = locale.getSnapshot().revision;
  plugin.apply(ctx);
  assert.equal(locale.getSnapshot().revision, beforeReapply + 1);
  tree = walk(page());
  assert.deepEqual(labels(tree), ['概览', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  effects[1](); effects[1]();
});

test('experience library shows evidence, outcomes, source titles and posts trimmed evidence, outcome and source payloads', async () => {
  const calls=[]; const expItem={id:'exp-1',title:'Lesson one',state:'active',revision:4,theme:'ops',excerpt:'Deploy after verifying backups.',updatedAt:'2026-12-23T00:00:02.000Z',evidenceCount:2,feedbackCount:1,lastOutcome:'helped',evidence:[{id:'e1',sourceId:'src-1',stance:'supports',excerpt:'It worked in staging.',independenceKey:'team-a',actor:'alice',createdAt:'2026-12-23T00:00:00.000Z'},{id:'e2',sourceId:'src-2',stance:'supports',excerpt:null,independenceKey:'team-b',actor:null,createdAt:'2026-12-23T00:00:01.000Z'}],feedback:[{id:'f1',outcome:'helped',note:'Observed in production.',actor:'bob',createdAt:'2026-12-23T00:00:02.000Z'}]};
  const view={enabled:true,view:'inbox',data:{generatedAt:'2026-12-24T04:00:00.000Z',total:0,items:[],experience:{total:1,items:[expItem],sources:[{id:'src-1',kind:'conversation',uri:'session://a',title:'Session A',createdAt:'2026-12-23T00:00:00.000Z'},{id:'src-2',kind:'doc',uri:'doc://b',title:null,createdAt:'2026-12-23T00:00:00.000Z'}]}}};
  const fetch=async (url,opts={})=>{ calls.push({url:String(url),method:opts.method||'GET',body:opts.body}); if(String(url).startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const harness=uiHarness('inbox',view,{fetch}); const host=harness.renderPage().find(n=>n.type&&n.type.name==='InboxPanel'); assert.ok(host);
  let tree=harness.renderChild(host); assert.ok(tree.some(n=>n.props && n.props['data-engram-inbox-empty']==='all'),'empty pending queue has its own empty state');
  const libraryTab=tree.find(n=>n.props && n.props['data-engram-inbox-tab']==='library'); assert.ok(libraryTab); libraryTab.props.onClick(); tree=harness.renderChild(host);
  const detail=tree.find(n=>n.props && n.props['data-engram-experience-detail']==='exp-1'); assert.ok(detail);
  const detailText=JSON.stringify(detail); assert.ok(detailText.includes('It worked in staging.')); assert.ok(detailText.includes('Session A')); assert.ok(detailText.includes('No excerpt provided.')); assert.ok(detailText.includes('team-a')); assert.ok(detailText.includes('alice')); assert.ok(detailText.includes('Observed in production.')); assert.ok(detailText.includes('supports'));
  assert.equal(tree.some(n=>n.props && n.props['data-engram-experience-form']),false,'forms stay closed until requested');
  let ev=tree.find(n=>n.props && n.props['data-engram-experience-action']==='evidence'); await ev.props.onClick(); tree=harness.renderChild(host);
  assert.equal(tree.find(n=>n.props && n.props['data-engram-experience-form']).props['data-engram-experience-form'],'evidence');
  const field=async (key,value)=>{ tree=harness.renderChild(host); const el=tree.find(n=>n.props && (n.props['data-engram-experience-field']===key || n.props['data-engram-experience-source-field']===key)); assert.ok(el,'missing field '+key); el.props.onChange({target:{value}}); tree=harness.renderChild(host); return el; };
  tree=harness.renderChild(host); let f=tree.find(n=>n.props && n.props['data-engram-experience-field']==='sourceId'); assert.equal(f.props.value,'src-1'); f=tree.find(n=>n.props && n.props['data-engram-experience-field']==='stance'); assert.equal(f.props.value,'supports');
  await field('excerpt','  Ran in CI  '); await field('independenceKey','  team-a  '); await field('actor','  alice  ');
  let submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.attachEvidence'); assert.ok(submit); assert.equal(submit.props.disabled,false);
  await submit.props.onClick(); await new Promise(r=>setTimeout(r,0)); tree=harness.renderChild(host);
  let posts=calls.filter(c=>c.url==='engram-api/command').map(c=>JSON.parse(c.body)); assert.deepEqual(posts[0],{action:'experience.attachEvidence',input:{nodeId:'exp-1',sourceId:'src-1',stance:'supports',excerpt:'Ran in CI',independenceKey:'team-a',actor:'alice'}}); assert.equal(harness.states[2].status,'ok'); assert.equal(tree.some(n=>n.props && n.props['data-engram-experience-form']),false,'successful submit closes the form'); assert.ok(calls.filter(c=>String(c.url).startsWith('engram-api/view?name=inbox')).length>=1);
  ev=tree.find(n=>n.props && n.props['data-engram-experience-action']==='outcome'); await ev.props.onClick(); tree=harness.renderChild(host);
  assert.equal(tree.find(n=>n.props && n.props['data-engram-experience-form']).props['data-engram-experience-form'],'outcome');
  await field('outcome','hurt'); await field('note','  Broke staging  ');
  submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.recordOutcome'); assert.ok(submit); assert.equal(submit.props.disabled,false);
  await submit.props.onClick(); await new Promise(r=>setTimeout(r,0)); tree=harness.renderChild(host);
  posts=calls.filter(c=>c.url==='engram-api/command').map(c=>JSON.parse(c.body)); assert.deepEqual(posts[1],{action:'experience.recordOutcome',input:{nodeId:'exp-1',outcome:'hurt',note:'Broke staging'}});
  const sourceBtn=tree.find(n=>n.props && n.props['data-engram-experience-action']==='source'); await sourceBtn.props.onClick(); tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-experience-source-form')));
  f=tree.find(n=>n.props && n.props['data-engram-experience-source-field']==='kind'); assert.equal(f.props.value,'conversation'); await field('kind','manual'); await field('uri','  doc://runbook  '); await field('title','  Runbook  ');
  submit=tree.find(n=>n.props && n.props['data-engram-command']==='experience.addSource'); assert.ok(submit); await submit.props.onClick(); await new Promise(r=>setTimeout(r,0)); tree=harness.renderChild(host);
  posts=calls.filter(c=>c.url==='engram-api/command').map(c=>JSON.parse(c.body)); assert.deepEqual(posts[2],{action:'experience.addSource',input:{kind:'manual',uri:'doc://runbook',title:'Runbook'}}); assert.equal(harness.states[2].status,'ok');
});

test('experience evidence form disables attachment without sources and the empty library has a distinct state', async () => {
  const view={enabled:true,view:'inbox',data:{generatedAt:'2026-12-24T04:00:00.000Z',total:0,items:[],experience:{total:1,items:[{id:'exp-1',title:'Lesson one',state:'candidate',revision:1,theme:null,excerpt:'Candidate lesson',updatedAt:'2026-12-23T00:00:00.000Z',evidenceCount:0,feedbackCount:0,lastOutcome:null,evidence:[],feedback:[]}],sources:[]}}};
  const fetch=async (url)=>{ if(String(url).startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; throw new Error('unexpected '+url); };
  const harness=uiHarness('inbox',view,{fetch}); const host=harness.renderPage().find(n=>n.type&&n.type.name==='InboxPanel'); let tree=harness.renderChild(host);
  assert.equal(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-inbox-detail')),false,'empty pending queue is not rendered as an old audit list');
  const libraryTab=tree.find(n=>n.props && n.props['data-engram-inbox-tab']==='library'); libraryTab.props.onClick(); tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-experience-detail')));
  const hint=tree.find(n=>n.props && n.props['data-engram-verify-hint']==='exp-1'); assert.ok(hint); assert.match(JSON.stringify(hint),/2 independent supporting keys/);
  const open=tree.find(n=>n.props && n.props['data-engram-experience-action']==='evidence'); await open.props.onClick(); tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-experience-no-sources')));
  const attach=tree.find(n=>n.props && n.props['data-engram-command']==='experience.attachEvidence'); assert.equal(attach.props.disabled,true);
  const cancel=tree.find(n=>n.props && n.props['data-engram-command']==='experience.attachEvidence.cancel'); await cancel.props.onClick(); tree=harness.renderChild(host); assert.equal(tree.some(n=>n.props && n.props['data-engram-experience-form']),false);
  harness.states[1]={status:'ready',view:{enabled:true,view:'inbox',data:{total:0,items:[],experience:{total:0,items:[],sources:[]}}},error:null};
  const nextHost=harness.renderPage().find(n=>n.type&&n.type.name==='InboxPanel'); tree=harness.renderChild(nextHost);
  assert.ok(tree.some(n=>n.props && Object.prototype.hasOwnProperty.call(n.props,'data-engram-experience-empty')));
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
  assert.ok(css.includes('backdrop-filter: blur(12px)'),'floating tab bar keeps the neutral blur'); assert.equal(css.includes('saturate('), false, 'no saturated glass');
  assert.ok(css.includes('transition: none;') && css.includes('prefers-reduced-motion: reduce'),'motion respects the user preference');
  assert.ok(css.includes('color: var(--dsw-alias-label-primary-foreground)'),'primary action text uses the theme foreground token so it stays legible when dark tokens invert the primary background');
  assert.ok(css.includes('[data-engram-client] .wb-evidence { display: grid; gap: 0; }'),'evidence and outcome rows form a flat list');
  const evRuleAt=css.indexOf('[data-engram-client] .wb-ev-row {'); const evRule=css.slice(evRuleAt,css.indexOf('}',evRuleAt)+1); assert.ok(evRule.includes('border-top: 1px solid var(--eng-line)')); assert.ok(evRule.includes('background: transparent')); assert.ok(evRule.includes('border-radius: 0')); assert.equal(evRule.includes('border-radius: 10px'),false,'evidence rows are no longer nested cards');
  assert.ok(css.includes(':focus-visible { outline: 2px solid var(--eng-accent); outline-offset: 2px; }'),'focus ring follows the accent token'); assert.equal(css.includes('box-shadow'), false, 'no glow shadows remain');
  assert.ok(css.includes('@media (max-width: 760px)') && css.includes('min-width: 88px'),'narrow screens keep the navigation usable');
  assert.ok(/.engram-shell\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/.test(css),'root fills the host pane and contains layout');
  assert.ok(/\.engram-scroll\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto/.test(css),'workbench gets an explicit internal vertical scroller');
  const tabs=tree.filter(n=>n.props && n.props.role==='tab'); assert.equal(tabs.length,6);
  assert.ok(tabs.every(tab=>tab.props.className==='engram-tab')); assert.equal(tabs[0].props['aria-selected'],'true'); assert.equal(tabs[3].props['aria-selected'],'false');
  assert.equal(tree.find(n=>n.type==='h1' && n.props.className==='engram-title').children.join(''),'Engram');
  const subtitle=tree.find(n=>n.type==='p' && n.props.className==='engram-subtitle'); assert.equal(subtitle.props.className,'engram-subtitle'); assert.ok(subtitle.children.join('').length>0);
  const refresh=tree.find(n=>n.type==='button' && n.props && n.props['data-engram-refresh']!==undefined); assert.ok(refresh); assert.ok(walk(refresh).some(n=>n.children.join('').includes('Refresh')), 'refresh keeps its text label'); assert.ok(walk(refresh).some(n=>n.type==='svg' && n.props['aria-hidden']==='true'), 'refresh uses an inline svg icon');
});

function uiHarness(active, view, extra = {}, initialLocale = 'en') {
  const states = [active, { status: 'ready', view, error: null, tab: active, refreshing: false, refreshError: null }]; const setters = []; const refs = []; const pending = []; const cleanups = []; let cursor = 0; let pageHooks = 0;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; if (!setters[i]) setters[i] = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }; return [states[i], setters[i]]; },
    useRef(initial) { const i = cursor++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
    useEffect(fn) { pending.push(fn); },
  };
  const { plugin, window: mockWindow, document: mockDocument } = loadModule(react, extra); const { ctx, regs, locale } = fakeCtx(initialLocale); plugin.apply(ctx); const page = regs.find((r) => r.owner === 'main').value.component;
  return { states, setters, refs, pending, react, page, window: mockWindow, document: mockDocument, locale,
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
    themes: [{ id: 'theme-work', theme: 'work', label: 'Work', shape: 'sphere', count: 2 }, { id: 'theme-life', theme: 'life', label: 'Life', shape: 'sphere', count: 1 }],
    nodes: [
      { id: 'memory-1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', revision: 4, title: 'Release checklist', theme: 'work', themeId: 'theme-work', shape: 'dodecahedron', updatedAt: '2026-12-23T12:00:00.000Z' },
      { id: 'experience-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 2, title: 'Verify backups', theme: 'work', themeId: 'theme-work', shape: 'octahedron', updatedAt: '2026-12-23T12:01:00.000Z' },
      { id: 'skill-1', typeId: 'skill.entry', schemaVersion: 1, state: 'active', revision: 3, title: 'Release handbook', theme: 'life', themeId: 'theme-life', shape: 'cube', updatedAt: '2026-12-23T12:02:00.000Z' },
    ],
    edges: [{ id: 'edge-1', fromId: 'memory-1', toId: 'skill-1', relation: 'related-to' }],
  }, starSwitches: [
    { id: 'ui.star-map.labels', enabled: false }, { id: 'ui.star-map.layers', enabled: true }, { id: 'ui.star-map.relations', enabled: true },
    { id: 'ui.star-map.motion', enabled: false }, { id: 'ui.star-map.breathing', enabled: false }, { id: 'ui.star-map.stardust', enabled: false },
    { id: 'ui.star-map.enter-motion', enabled: true }, { id: 'ui.star-map.lod', enabled: true },
  ], uiSwitches: [{ id: 'ui.star-map', enabled: true }, { id: 'ui.star-map.enter-motion', enabled: true }, { id: 'ui.star-map.lod', enabled: true }] };
}

function starShellHarness(starmapView, options = {}) {
  let clock = Date.now() + 1000; const frames = new Map(); let nextId = 1;
  const raf = { requestAnimationFrame(fn) { const id = nextId++; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const calls = []; let starViewNow = starmapView;
  const pageView = options.pageView || { enabled: true, view: 'inbox', data: { total: 0, items: [], experience: { total: 0, items: [], sources: [] } }, uiSwitches: [{ id: 'ui.shell', enabled: true }, { id: 'ui.star-map', enabled: true }, { id: 'ui.star-map.enter-motion', enabled: true }, { id: 'ui.star-map.lod', enabled: true }] };
  const fetch = async (url, opts = {}) => {
    const target = String(url); calls.push({ url: target, method: opts.method || 'GET', body: opts.body });
    if (target === 'engram-api/command') { if (options.onCommand) options.onCommand(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; }
    if (target.includes('name=star-map')) { const view = typeof starViewNow === 'function' ? starViewNow() : starViewNow; return { ok: true, status: 200, json: async () => ({ ok: true, view }) }; }
    return { ok: true, status: 200, json: async () => ({ ok: true, view: pageView }) };
  };
  const instances = new Map(); let current = null; const pending = [];
  const nextHook = (kind, init) => { if (!current.hooks[current.index]) current.hooks[current.index] = { kind, value: init() }; const h = current.hooks[current.index]; current.index += 1; return h; };
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const h = nextHook('state', () => typeof initial === 'function' ? initial() : initial); return [h.value, (v) => { h.value = typeof v === 'function' ? v(h.value) : v; }]; },
    useRef(initial) { return nextHook('ref', () => ({ current: initial })).value; },
    useEffect(fn, deps) { const h = nextHook('effect', () => ({ fn: null, deps: undefined, cleanup: null, queued: false })); const changed = !h.deps || !deps || deps.length !== h.deps.length || deps.some((d, i) => !Object.is(d, h.deps[i])); h.fn = fn; h.deps = deps; if (changed && !h.queued) { h.queued = true; pending.push(h); } },
  };
  const render = (name, Component, props) => { if (!instances.has(name)) instances.set(name, { hooks: [], index: 0 }); current = instances.get(name); current.index = 0; return Component(props); };
  const commit = () => { while (pending.length) { const h = pending.shift(); h.queued = false; if (typeof h.cleanup === 'function') h.cleanup(); const c = h.fn(); h.cleanup = typeof c === 'function' ? c : null; } };
  const { plugin, window: mockWindow, document: mockDocument } = loadModule(react, { fetch, requestAnimationFrame: raf.requestAnimationFrame, cancelAnimationFrame: raf.cancelAnimationFrame, performance: { now: () => clock } });
  const { ctx, regs, locale, dicts } = fakeCtx(options.locale || 'en'); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component;
  const overlay = regs.find((r) => r.owner === 'shell.overlay').value.component;
  const store = plugin.__star.getStarStore();
  const step = (count = 1, ms = 16) => { for (let i = 0; i < count; i += 1) { clock += ms; const cbs = [...frames.values()]; frames.clear(); for (const fn of cbs) fn(clock); } };
  const api = { plugin, store, locale, dicts, calls, raf, frames, page, overlay, render, commit, step, mockWindow,
    renderPage() { return walk(render('page', page, {})); },
    renderOverlay() { return walk(render('overlay', overlay, {})); },
    renderStage(ovTree) { const host = ovTree.find((n) => n.type && n.type.name === 'StarMapPanel'); return host ? walk(render('stage', host.type, host.props)) : null; },
    setStarView(next) { starViewNow = next; },
    async open() {
      let tree = api.renderPage(); api.commit(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); tree = api.renderPage();
      const scrollNode = tree.find((n) => n.props && n.props['data-engram-scroll']); if (scrollNode && scrollNode.props.ref) scrollNode.props.ref.current = { scrollTop: 0 };
      const entry = tree.find((n) => n.props && n.props['data-engram-star-entry'] !== undefined); assert.ok(entry, 'star entry');
      const fakeEntry = { focused: 0, focus() { fakeEntry.focused += 1; }, getBoundingClientRect() { return { left: 24, top: 18, width: 36, height: 36 }; } };
      entry.props.ref.current = fakeEntry; api.fakeEntry = fakeEntry;
      entry.props.onClick(); tree = api.renderPage(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
      let ovTree = api.renderOverlay(); const rootNode = ovTree.find((n) => n.props && n.props['data-engram-star-overlay'] !== undefined); assert.ok(rootNode);
      const fakeOverlay = { focused: 0, focusables: [], focus() { fakeOverlay.focused += 1; }, getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 800 }; }, querySelectorAll() { return fakeOverlay.focusables; } };
      rootNode.props.ref.current = fakeOverlay; api.fakeOverlay = fakeOverlay;
      const stageEl = ovTree.find((n) => n.props && n.props.className === 'engram-star-stage'); stageEl.props.ref.current = { style: {} };
      api.commit(); ovTree = api.renderOverlay(); const stageTree = api.renderStage(ovTree); const canvasNode = stageTree.find((n) => n.type === 'canvas');
      const surface = fakeCanvas(); canvasNode.props.ref.current = surface.canvas; api.commit(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
      api.step(options.frames ?? 30, 16); tree = api.renderPage(); ovTree = api.renderOverlay(); api.commit(); const finalStage = api.renderStage(ovTree);
      api.tree = tree; api.ovTree = ovTree; api.stageTree = finalStage; api.surface = surface; api.canvasNode = canvasNode;
      return api;
    } };
  return api;
}

test('star map opens on the ported legacy v0.61.1 star-sea renderer, labels off, flags and layers stay available', async () => {
  const h = await starShellHarness(starView()).open();
  const surface = h.surface; const stageTree = h.stageTree; const ovTree = h.ovTree;
  assert.equal(h.tree.some((n) => n.type === 'pre'), false, 'the raw JSON debug shell is gone');
  assert.ok(h.tree.some((n) => n.props && n.props['data-engram-star-entry'] !== undefined), 'the entry opens the overlay');
  const canvasNode = stageTree.find((n) => n.type === 'canvas'); assert.ok(canvasNode);
  assert.equal(canvasNode.props['data-engram-star-layout-selected'], 'orbit'); assert.equal(canvasNode.props['data-engram-star-projection'], 'perspective-3d'); assert.equal(canvasNode.props['data-engram-star-renderer'], 'legacy-v0.61.1-port', 'orbit uses the ported legacy renderer');
  assert.equal(surface.texts.length, 0, 'labels off draws no text');
  assert.ok(surface.ops.filter((o) => o[0] === 'fillRect').length >= 1, 'legacy sky and vignette are painted');
  assert.ok(surface.gradients.length >= 1, 'legacy halos use radial gradients');
  assert.ok(surface.arcs.length >= 10, 'the legacy starfield/node halos are painted');
  assert.equal(surface.ops.filter((o) => o[0] === 'ellipse').length, 0, 'no flat screen-space ellipses');
  assert.equal(typeof surface.listeners.pointerdown, 'function'); assert.equal(typeof surface.listeners.wheel, 'function');
  const flags = ovTree.filter((n) => n.props && n.props['data-engram-star-switch']); assert.equal(flags.length, 6); assert.deepEqual(flags.map((n) => n.props['aria-pressed']), ['false', 'true', 'true', 'false', 'false', 'false']);
  h.commit(); assert.equal(h.plugin.__star.getStarState().phase, 'open');
});

test('ported star-sea keeps labels off until enabled, exposes label text, and still hands over to the layered renderer', async () => {
  const app = await starShellHarness(starView()).open();
  assert.equal(app.surface.texts.length, 0, 'labels remain off by default');
  const labelledView = starView(); labelledView.starSwitches = labelledView.starSwitches.map((sw) => sw.id === 'ui.star-map.labels' ? { ...sw, enabled: true } : sw);
  const onApp = await starShellHarness(labelledView).open();
  assert.ok(onApp.surface.texts.length > 0, 'enabling labels paints text through the ported label pass');
  assert.ok(onApp.surface.texts.some((t) => ['Work', 'Life', 'Engram', 'Release checklist', 'Verify backups', 'Release handbook'].some((label) => String(t[0]).includes(label))), 'real theme, root or atom labels are drawn');
  onApp.ovTree.find((n) => n.props && n.props['data-engram-star-layout'] === 'layers').props.onClick();
  onApp.commit(); const ov2 = onApp.renderOverlay(); const stage2 = onApp.renderStage(ov2); const layerCanvas = stage2.find((n) => n.type === 'canvas'); assert.ok(layerCanvas);
  assert.equal(layerCanvas.props['data-engram-star-renderer'], 'star-sea-layers'); assert.equal(layerCanvas.props['data-engram-star-layout-selected'], 'layers');
  const layer = fakeCanvas(); layerCanvas.props.ref.current = layer.canvas; onApp.commit(); onApp.step(30, 16);
  assert.ok(layer.arcs.length > 0, 'layered mode still renders nodes'); assert.ok(layer.texts.length > 0, 'labels are still honoured in layered mode');
  const before = onApp.calls.length; onApp.ovTree = onApp.renderOverlay();
  const flagBtn = onApp.ovTree.find((n) => n.props && n.props['data-engram-star-switch'] === 'ui.star-map.labels'); assert.ok(flagBtn);
  flagBtn.props.onClick(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  const command = onApp.calls.slice(before).find((c) => c.url === 'engram-api/command'); assert.ok(command);
  assert.deepEqual(JSON.parse(command.body), { action: 'controls.setEnabled', input: { id: 'ui.star-map.labels', enabled: false } });
});

test('inbox landing stays lazy; star map mounts on demand with pan drag, wheel zoom, reset, hover and node selection', async () => {
  const richView = starView(); richView.starSwitches = richView.starSwitches.map((sw) => ['ui.star-map.stardust', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing'].includes(sw.id) ? { ...sw, enabled: true } : sw);
  const lazy = starShellHarness(richView); const landing = lazy.renderPage(); lazy.commit();
  assert.equal(landing.some((n) => n.type && n.type.name === 'StarMapPanel'), false); assert.equal(landing.some((n) => n.type === 'canvas'), false);
  assert.equal(lazy.frames.size, 0, 'no animation frame is scheduled by the landing workbench');
  const app = await starShellHarness(richView).open(); const surface = app.surface; const canvasNode = app.canvasNode; const cam = app.plugin.__star.getStarCamera();
  assert.equal(canvasNode.props['data-engram-star-render-style'], 'legacy-star-sea'); assert.equal(canvasNode.props['data-engram-star-renderer'], 'legacy-v0.61.1-port');
  assert.equal(surface.texts.length, 0, 'labels off draws no text');
  assert.ok(surface.gradients.length >= 20, 'legacy star cores and halos use radial gradients');
  assert.ok(surface.ops.filter((o) => o[0] === 'fillRect').length >= 24, 'sky and vignette are drawn per legacy frame');
  assert.ok(surface.arcs.length > 100, 'star dust and hot cores are painted');
  assert.ok(surface.ops.some((o) => o[0] === 'lineTo'), 'star rays and relation edges are strokes');
  const zoomOutBtn = () => app.renderOverlay().find((n) => n.props && n.props['data-engram-star-zoom'] === 'out');
  const resetText = () => app.renderOverlay().find((n) => n.props && n.props['data-engram-star-zoom'] === 'reset').children.join('');
  zoomOutBtn().props.onClick(); app.step(20, 16); const beforeWheel = Number.parseInt(resetText(), 10); assert.ok(beforeWheel < 100, 'zoom out drives the legacy camera');
  assert.equal(typeof surface.listeners.wheel, 'function'); let prevented = false; surface.listeners.wheel({ deltaY: -100, clientX: 480, clientY: 280, preventDefault() { prevented = true; } });
  assert.ok(prevented, 'wheel zoom keeps the page from scrolling'); app.step(30, 16);
  const afterWheel = Number.parseInt(resetText(), 10); assert.ok(afterWheel > beforeWheel, 'wheel zoom updates the HUD zoom label');
  app.renderOverlay().find((n) => n.props && n.props['data-engram-star-zoom'] === 'reset').props.onClick(); app.step(4, 16);
  assert.equal(resetText(), '100%', 'reset fits the legacy camera at 100%');
  // drag pans the legacy camera by default
  const winListeners = app.mockWindow.__listeners; const fireWin = (type, event) => { for (const fn of [...(winListeners.get(type) || [])]) fn(event); };
  surface.listeners.pointerdown({ button: 0, clientX: 480, clientY: 280, pointerId: 1 });
  fireWin('pointermove', { clientX: 548, clientY: 304, pointerId: 1, target: surface.canvas }); fireWin('pointerup', { clientX: 548, clientY: 304, pointerId: 1, target: surface.canvas });
  assert.equal(cam.panX, -68); assert.equal(cam.panY, -24);
  app.step(4, 16);
  // hover a projected node, then click it to open the detail panel
  const offset = surface.ops.length; app.step(1, 16);
  const points = surface.ops.slice(offset).filter((o) => o[0] === 'translate').map((o) => [o[1], o[2]]).filter(([x, y]) => x > 0 && y > 0 && x < 960 && y < 560);
  const titles = ['Release checklist', 'Verify backups', 'Release handbook'];
  const candidates = [];
  for (const [x, y] of points) { fireWin('pointermove', { target: surface.canvas, clientX: x, clientY: y }); if (surface.canvas.style.cursor === 'pointer') candidates.push([x, y]); }
  assert.ok(candidates.length > 0, 'hovering a projected legacy node changes the cursor');
  let detail = null; let clicked = false;
  for (const [x, y] of candidates) {
    fireWin('pointermove', { target: surface.canvas, clientX: x, clientY: y });
    surface.listeners.pointerdown({ button: 0, clientX: x, clientY: y, pointerId: 2 });
    fireWin('pointerup', { clientX: x, clientY: y, pointerId: 2, target: surface.canvas });
    const ov = app.renderOverlay(); const found = ov.find((n) => n.props && n.props['data-engram-star-detail']);
    if (found && titles.some((title) => JSON.stringify(found).includes(title))) { detail = found; clicked = true; break; }
  }
  assert.ok(clicked, 'clicking a legacy-picked node opens the detail');
  assert.ok(titles.some((title) => JSON.stringify(detail).includes(title)));
  assert.ok(app.renderOverlay().find((n) => n.type === 'canvas') === undefined); assert.ok(app.stageTree.find((n) => n.type === 'canvas').props.onKeyDown, 'keyboard exploration remains attached to the canvas');
});

function knowledgeUiFixture() {
  const stamp='2026-12-24T02:00:00.000Z';
  const themeWork={themeId:'theme-work',theme:'work',label:'Work',count:2,children:[{typeId:'memory.fact',label:'memory',shape:'dodecahedron',count:2,nodes:[{id:'old-1',title:'Old preference',state:'superseded',revision:2},{id:'new-1',title:'New preference',state:'active',revision:1}]}]};
  const themeOps={themeId:'theme-ops',theme:'ops',label:'Ops',count:1,children:[{typeId:'experience.lesson',label:'experience',shape:'octahedron',count:1,nodes:[{id:'exp-1',title:'Verify backups',state:'verified',revision:3}]}]};
  const base={enabled:true,view:'knowledge-tree',data:{generatedAt:stamp,totalThemes:2,totalNodes:3,totalEdges:1,themes:[themeWork,themeOps],edges:[{id:'edge-1',fromId:'old-1',toId:'new-1',relation:'superseded-by'}]}};
  const details={
    'old-1':{id:'old-1',typeId:'memory.fact',schemaVersion:1,state:'superseded',revision:2,title:'Old preference',theme:'work',themeId:'theme-work',shape:'dodecahedron',updatedAt:stamp,data:{text:'OLD_PREFERENCE_TEXT',tags:['legacy'],scope:'ops',kind:'preference',confidence:0.8},relations:[{id:'edge-1',relation:'superseded-by',direction:'outgoing',peer:{id:'new-1',title:'New preference',typeId:'memory.fact',state:'active'}}]},
    'new-1':{id:'new-1',typeId:'memory.fact',schemaVersion:1,state:'active',revision:1,title:'New preference',theme:'work',themeId:'theme-work',shape:'dodecahedron',updatedAt:stamp,data:{text:'NEW_PREFERENCE_TEXT'},relations:[{id:'edge-1',relation:'superseded-by',direction:'incoming',peer:{id:'old-1',title:'Old preference',typeId:'memory.fact',state:'superseded'}}]},
    'exp-1':{id:'exp-1',typeId:'experience.lesson',schemaVersion:1,state:'verified',revision:3,title:'Verify backups',theme:'ops',themeId:'theme-ops',shape:'octahedron',updatedAt:stamp,data:{text:'EXPERIENCE_DETAIL_TEXT',conditions:['windows'],tags:['review'],scope:'desktop',confidence:0.7},relations:[]}
  };
  const calls=[];
  const fetch=async(url)=>{ calls.push(String(url)); const u=new URL(String(url),'http://local'); const nodeId=u.searchParams.get('nodeId'); if(nodeId){ const detail=details[nodeId]; return detail?{ok:true,status:200,json:async()=>({ok:true,view:{...base,data:{...base.data,detail}}})}:{ok:false,status:404,json:async()=>({ok:false,error:'missing detail'})}; } return {ok:true,status:200,json:async()=>({ok:true,view:base})}; };
  return {base,details,fetch,calls};
}
async function mountKnowledge(fx,locale='en') { const harness=uiHarness('knowledge-tree',fx.base,{fetch:fx.fetch},locale); const host=harness.renderPage().find(n=>n.type&&n.type.name==='KnowledgeTreePanel'); assert.ok(host); let tree=harness.renderChild(host); harness.commit(); await new Promise(r=>setTimeout(r,0)); tree=harness.renderChild(host); return {harness,host,tree}; }

test('knowledge map renders a theme/type/shape directory and loads selected node detail by nodeId', async () => {
  const fx=knowledgeUiFixture(); const {harness,host}=await mountKnowledge(fx); let tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props&&n.props['data-engram-tree']!==undefined)); const text=JSON.stringify(tree); assert.ok(text.includes('2 themes · 3 nodes · 1 relations')); assert.ok(tree.filter(n=>n.type==='svg'&&n.props.className==='wb-shape').length>=3,'shapes are drawn, not just text');
  assert.ok(tree.some(n=>n.props&&n.props['data-engram-theme-card']==='theme-work')); assert.equal(tree.some(n=>n.props&&n.props['data-engram-tree-node']==='exp-1'),false,'collapsed theme nodes are not rendered');
  let detail=tree.find(n=>n.props&&n.props['data-engram-tree-detail']==='old-1'); assert.ok(detail); const oldText=JSON.stringify(detail); assert.ok(oldText.includes('OLD_PREFERENCE_TEXT')); assert.ok(oldText.includes('legacy')); assert.ok(oldText.includes('superseded')); assert.ok(oldText.includes('#2')); assert.ok(fx.calls.some(u=>u.includes('nodeId=old-1')));
  tree.find(n=>n.props&&n.props['data-engram-tree-theme']==='theme-ops').props.onClick(); tree=harness.renderChild(host); assert.ok(tree.some(n=>n.props&&n.props['data-engram-tree-node']==='exp-1'),'expanding another theme reveals its nodes');
  tree.find(n=>n.props&&n.props['data-engram-tree-node']==='exp-1').props.onClick(); tree=harness.renderChild(host); harness.commit(); await new Promise(r=>setTimeout(r,0)); tree=harness.renderChild(host);
  detail=tree.find(n=>n.props&&n.props['data-engram-tree-detail']==='exp-1'); assert.ok(detail); const dtext=JSON.stringify(detail); for (const expected of ['EXPERIENCE_DETAIL_TEXT','windows','review','desktop','0.7','#3']) assert.ok(dtext.includes(expected),'detail renders '+expected); assert.ok(fx.calls.some(u=>u.includes('nodeId=exp-1')));
});

test('knowledge map relationships navigate to peers in both directions and expose no write commands', async () => {
  const fx=knowledgeUiFixture(); const {harness,host}=await mountKnowledge(fx); let tree=harness.renderChild(host);
  let detail=tree.find(n=>n.props&&n.props['data-engram-tree-detail']==='old-1'); assert.ok(detail); assert.ok(JSON.stringify(detail).includes('Superseded by'));
  let rel=walk(detail).find(n=>n.props&&n.props['data-engram-tree-related-node']==='new-1'); assert.ok(rel); rel.props.onClick(); tree=harness.renderChild(host); harness.commit(); await new Promise(r=>setTimeout(r,0)); tree=harness.renderChild(host);
  detail=tree.find(n=>n.props&&n.props['data-engram-tree-detail']==='new-1'); assert.ok(detail); const text=JSON.stringify(detail); assert.ok(text.includes('NEW_PREFERENCE_TEXT')); assert.ok(text.includes('Supersedes'));
  rel=walk(detail).find(n=>n.props&&n.props['data-engram-tree-related-node']==='old-1'); assert.ok(rel,'incoming relation links back to the peer');
  assert.equal(tree.some(n=>n.props&&String(n.props['data-engram-command']||'').length>0),false,'the knowledge map is read-only'); assert.ok(fx.calls.every(u=>u.startsWith('engram-api/view?name=knowledge-tree')));
});

test('knowledge map search and type filters narrow nodes and show a clearable filter-empty state', async () => {
  const fx=knowledgeUiFixture(); const {harness,host}=await mountKnowledge(fx); let tree=harness.renderChild(host);
  let search=tree.find(n=>n.props&&n.props['data-engram-tree-search']!==undefined); search.props.onChange({target:{value:'Verify'}}); tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props&&n.props['data-engram-tree-node']==='exp-1')); assert.equal(tree.some(n=>n.props&&n.props['data-engram-tree-node']==='old-1'),false);
  tree.find(n=>n.props&&n.props['data-engram-tree-type']==='memory.fact').props.onClick(); tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props&&n.props['data-engram-tree-empty']==='filter'));
  tree.find(n=>n.props&&n.props['data-engram-tree-clear']!==undefined).props.onClick(); tree=harness.renderChild(host);
  assert.ok(tree.some(n=>n.props&&n.props['data-engram-theme-card']==='theme-work')); assert.ok(tree.some(n=>n.props&&n.props['data-engram-theme-card']==='theme-ops'));
});

function traceUiFixture() {
  const now=Date.now(); const iso=(offset)=>new Date(now+offset).toISOString();
  const runs=[
    {id:'run-fail',kind:'sleep',status:'failed',cursorBefore:{sourceId:'s1',cursor:'c0'},cursorAfter:{sourceId:'s1',cursor:'c0'},startedAt:iso(-3600000),endedAt:iso(-3600000+1250),error:'model timeout after 60 seconds',stats:{trigger:'manual',sourceId:'s1',items:{total:4,created:3,duplicates:1,failed:1},batches:[{batchId:'batch-b',cursor:'c1',items:{total:2,created:1,duplicates:1,failed:1},model:'m1'},{batchId:'batch-a',cursor:'c0',items:{total:2,created:2,duplicates:0,failed:0},model:'m1'}],models:['m1','m2','m3','m4','m5','m6','m7','m8','m9'],usage:{input_tokens:10,output_tokens:20,cache_read_input_tokens:3,cache_write_input_tokens:4,reasoning_tokens:5,total_tokens:30,requests:2,retries:1,extra_metric:99},index:{status:'ok',nodes:3},flags:{ok:false},note:'KEEP_THIS_FIELD'}},
    {id:'run-ok',kind:'manual',status:'succeeded',cursorBefore:{n:1},cursorAfter:{n:2},startedAt:iso(-7200000),endedAt:iso(-7199000),error:null,stats:{ok:1}},
    {id:'run-old',kind:'sleep',status:'succeeded',cursorBefore:null,cursorAfter:null,startedAt:iso(-10*24*60*60*1000),endedAt:iso(-10*24*60*60*1000+10),error:null,stats:{}}
  ];
  const outbox=[
    {id:'evt-2',eventType:'node.transitioned',subjectId:'memory-1',revision:5,payload:{from:'candidate',to:'active',data:{text:'PAYLOAD_NESTED_MARKER'}},createdAt:iso(-1800000),processedAt:null},
    {id:'evt-1',eventType:'node.created',subjectId:'exp-1',revision:1,payload:{text:'PROCESSED_PAYLOAD_MARKER'},createdAt:iso(-5400000),processedAt:iso(-5390000)}
  ];
  return {enabled:true,view:'runtime-trace',data:{generatedAt:iso(0),runs,outbox,totals:{runs:55,outbox:60,pendingOutbox:7}}};
}

test('runtime trace shows totals, full cursor/stats/error detail without slicing keys', () => {
  const view=traceUiFixture(); const harness=uiHarness('runtime-trace',view); const host=harness.renderPage().find(n=>n.type&&n.type.name==='TracePanel'); assert.ok(host); const tree=harness.renderChild(host);
  const text=JSON.stringify(tree); assert.ok(text.includes('55 runs · 60 events · 7 pending')); assert.ok(text.includes('Filters apply to the last 3 loaded records.'));
  const rows=tree.filter(n=>n.props&&n.props['data-engram-run']); assert.deepEqual(rows.map(n=>n.props['data-engram-run']),['run-fail','run-ok','run-old']); assert.ok(JSON.stringify(rows[0]).includes('Failed'));
  const detail=tree.find(n=>n.props&&n.props['data-engram-run-detail']==='run-fail'); assert.ok(detail); const dt=JSON.stringify(detail);
  for(const expected of ['model timeout after 60 seconds','KEEP_THIS_FIELD','cache_read_input_tokens','extra_metric','reasoning_tokens','batch-b','Total items']) assert.ok(dt.includes(expected),'run detail keeps '+expected);
  assert.ok(dt.includes('Cursor did not advance')); assert.ok(dt.includes('c0')); assert.ok(dt.includes('1250 ms'));
  const duration=walk(detail).find(n=>n.props&&n.props['data-engram-run-duration']!==undefined); assert.equal(duration.props['data-engram-run-duration'],'1250');
  assert.ok(dt.includes('raw stats JSON')===false && dt.includes('Raw stats JSON'),'raw stats are available behind a disclosure');
});

test('runtime trace outbox detail shows processedAt state and nested payload, with processing filters', () => {
  const view=traceUiFixture(); const harness=uiHarness('runtime-trace',view); const host=harness.renderPage().find(n=>n.type&&n.type.name==='TracePanel'); let tree=harness.renderChild(host);
  tree.find(n=>n.props&&n.props['data-engram-trace-tab']==='outbox').props.onClick(); tree=harness.renderChild(host);
  let detail=tree.find(n=>n.props&&n.props['data-engram-outbox-detail']==='evt-2'); assert.ok(detail); let dt=JSON.stringify(detail); assert.ok(dt.includes('Not processed yet')); assert.ok(dt.includes('PAYLOAD_NESTED_MARKER')); assert.ok(dt.includes('candidate'));
  tree.find(n=>n.props&&n.props['data-engram-outbox-event']==='evt-1').props.onClick(); tree=harness.renderChild(host); detail=tree.find(n=>n.props&&n.props['data-engram-outbox-detail']==='evt-1'); assert.ok(detail); dt=JSON.stringify(detail); assert.ok(dt.includes('PROCESSED_PAYLOAD_MARKER')); assert.ok(dt.includes('node.created')); assert.equal(dt.includes('Not processed yet'),false); assert.ok(dt.includes('Raw payload JSON'));
  tree.find(n=>n.props&&n.props['data-engram-outbox-status']==='pending').props.onClick(); tree=harness.renderChild(host); assert.deepEqual(tree.filter(n=>n.props&&n.props['data-engram-outbox-event']).map(n=>n.props['data-engram-outbox-event']),['evt-2']);
  tree.find(n=>n.props&&n.props['data-engram-outbox-status']==='processed').props.onClick(); tree=harness.renderChild(host); assert.deepEqual(tree.filter(n=>n.props&&n.props['data-engram-outbox-event']).map(n=>n.props['data-engram-outbox-event']),['evt-1']);
});

test('runtime trace run filters by status, kind, range and query, with a clearable empty state', () => {
  const view=traceUiFixture(); const harness=uiHarness('runtime-trace',view); const host=harness.renderPage().find(n=>n.type&&n.type.name==='TracePanel'); let tree=harness.renderChild(host);
  const ids=()=>tree.filter(n=>n.props&&n.props['data-engram-run']).map(n=>n.props['data-engram-run']);
  tree.find(n=>n.props&&n.props['data-engram-run-status']==='failed').props.onClick(); tree=harness.renderChild(host); assert.deepEqual(ids(),['run-fail']);
  tree.find(n=>n.props&&n.props['data-engram-run-status']==='succeeded').props.onClick(); tree=harness.renderChild(host); assert.deepEqual(ids(),['run-ok','run-old']);
  tree.find(n=>n.props&&n.props['data-engram-run-status']==='all').props.onClick(); tree=harness.renderChild(host);
  tree.find(n=>n.props&&n.props['data-engram-run-kind']!==undefined).props.onChange({target:{value:'manual'}}); tree=harness.renderChild(host); assert.deepEqual(ids(),['run-ok']);
  tree.find(n=>n.props&&n.props['data-engram-run-kind']!==undefined).props.onChange({target:{value:'all'}}); tree=harness.renderChild(host);
  tree.find(n=>n.props&&n.props['data-engram-run-range']!==undefined).props.onChange({target:{value:'24h'}}); tree=harness.renderChild(host); assert.deepEqual(ids(),['run-fail','run-ok']);
  tree.find(n=>n.props&&n.props['data-engram-run-range']!==undefined).props.onChange({target:{value:'all'}}); tree=harness.renderChild(host);
  tree.find(n=>n.props&&n.props['data-engram-run-query']!==undefined).props.onChange({target:{value:'no-such-run'}}); tree=harness.renderChild(host); assert.ok(tree.some(n=>n.props&&n.props['data-engram-run-empty']==='filter'));
  tree.find(n=>n.props&&n.props['data-engram-run-clear']!==undefined).props.onClick(); tree=harness.renderChild(host); assert.deepEqual(ids(),['run-fail','run-ok','run-old']);
});

test('disabled, loading and error workbench states are page-shaped guidance, not JSON or a bare EmptyState', async () => {
  const disabled=uiHarness('inbox',{enabled:false,view:'inbox',data:null,reason:'disabled by feature switch'}); const dt=disabled.renderPage();
  assert.ok(dt.some(n=>n.props&&n.props['data-engram-view-disabled']==='inbox')); const dtext=JSON.stringify(dt); assert.ok(dtext.includes('disabled by a feature switch')); assert.ok(dtext.includes('This workbench is disabled')); assert.equal(dt.some(n=>n.type==='pre'),false);
  const loading=uiHarness('inbox',{enabled:true,view:'inbox',data:{}}); loading.states[1]={status:'loading',view:null,error:null,tab:'inbox'}; const lt=loading.renderPage(); assert.ok(lt.some(n=>n.props&&n.props['data-engram-loading']==='inbox')); assert.equal(lt.some(n=>n.type==='pre'),false);
  const failing=uiHarness('inbox',null); failing.states[1]={status:'error',view:null,error:'network down',tab:'inbox'}; const ft=failing.renderPage(); assert.ok(ft.some(n=>n.props&&n.props['data-engram-view-error']!==undefined)); assert.ok(JSON.stringify(ft).includes('network down')); assert.ok(ft.some(n=>n.type==='button'&&walk(n).some(c=>String(c.children?.join('')||'').includes('Try again')))); assert.equal(ft.some(n=>n.type==='pre'),false);
  const emptyStarH = await starShellHarness({ enabled: true, view: 'star-map', data: { root: { id: 'engram-root', title: 'Engram' }, themes: [], nodes: [], edges: [] }, starSwitches: [], uiSwitches: [{ id: 'ui.star-map', enabled: true }] }).open(); assert.ok(emptyStarH.stageTree.some(n => n.type && n.type.name === 'EmptyState'));
  for (const [name,view,hostName] of [['knowledge-tree',{enabled:true,view:'knowledge-tree',data:{generatedAt:'x',themes:[],edges:[]}},'KnowledgeTreePanel'],['inbox',{enabled:true,view:'inbox',data:{generatedAt:'x',total:0,items:[],experience:{total:0,items:[],sources:[]}}},'InboxPanel'],['runtime-trace',{enabled:true,view:'runtime-trace',data:{generatedAt:'x',runs:[],outbox:[]}},'TracePanel'],['controls',{enabled:true,view:'controls',data:{generatedAt:'x',enabled:0,disabled:0,switches:[]}},'ControlsPanel']]) {
    const h=uiHarness(name,view); const host=h.renderPage().find(n=>n.type&&n.type.name===hostName); assert.ok(host,name+' empty host'); const t=h.renderChild(host); const et2=JSON.stringify(t); assert.ok(et2.includes('No ')||et2.includes('Your review queue is clear')||et2.includes('还没有'),name+' empty message');
  }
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
      Object.assign(item, { name: payload.input.name, description: payload.input.description, state: 'draft', revision: item.revision + 1, tags: payload.input.tags || [], updatedAt: stamp(), actions: ['activate', 'revise', 'retire'] });
      const detail = details[item.id]; Object.assign(detail, { ...item, whenToUse: payload.input.whenToUse || null, body: payload.input.body, markdown: payload.input.body, disableModelInvocation: !!payload.input.disableModelInvocation, userInvocable: payload.input.userInvocable !== false });
      detail.history = [...(detail.history || []), { revision: item.revision, state: 'draft', revHash: '8'.repeat(64), actor: 'skill-pack', reason: null, createdAt: item.updatedAt }];
      return { ok: true, status: 200, json: async () => ({ ok: true, result: item }) };
    }
    const verb = String(payload.action).split('.')[1];
    if (['activate', 'deprecate', 'retire', 'restore'].includes(verb)) {
      seq += 1; const item = find(payload.input.nodeId); if (!item) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'missing skill' }) };
      const next = verb === 'activate' ? 'active' : verb === 'restore' ? 'draft' : verb === 'deprecate' ? 'deprecated' : 'retired';
      item.state = next; item.revision += 1; item.updatedAt = stamp(); item.actions = next === 'draft' ? ['activate', 'revise', 'retire'] : next === 'active' ? ['deprecate', 'retire', 'revise'] : next === 'deprecated' ? ['retire', 'revise'] : ['restore'];
      const detail = details[item.id]; detail.state = next; detail.revision = item.revision; detail.updatedAt = item.updatedAt; detail.actions = item.actions;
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
  const harness = uiHarness('inbox', inboxView, { fetch }); const page = harness.renderPage(); const inboxHost = page.find((n) => n.type && n.type.name === 'InboxPanel'); assert.ok(inboxHost); let tree = harness.renderChild(inboxHost);
  assert.equal(tree.some((n) => n.props && typeof n.props['data-engram-command'] === 'string' && n.props['data-engram-command'].startsWith('skill.')), false, 'the inbox never renders a skill command even if an old DTO still lists skill actions');
  const hint = tree.find((n) => n.props && n.props['data-engram-skill-review-hint'] === 'auto-1'); assert.ok(hint); assert.match(JSON.stringify(hint), /reviewed in Skills/);
  const go = tree.find((n) => n.props && n.props['data-engram-goto-skill-review'] === 'auto-1'); assert.ok(go, 'the inbox offers a jump to the skill studio');
  await go.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.states[0], 'skill-manager'); assert.equal(harness.states[5], 'auto-1', 'the clicked draft becomes the studio focus');
  harness.states.length = 7; // the inbox unmounts; its local hooks must not leak into the studio
  harness.states[1] = { status: 'ready', view: fx.view, error: null }; tree = harness.renderPage();
  const host = tree.find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host); assert.equal(host.props.focusId, 'auto-1');
  let studio = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0)); studio = harness.renderChild(host);
  const row = studio.find((n) => n.props && n.props['data-engram-skill-row'] === 'auto-1'); assert.ok(row); assert.equal(row.props['aria-pressed'], 'true', 'the linked draft is preselected');
  assert.equal(studio.some((n) => n.props && (n.props['data-engram-revise-form'] !== undefined || n.props['data-engram-skill-draft-form'] !== undefined || n.props['data-engram-external-items'] !== undefined)), false, 'legacy revise forms and dead external/new-skill blocks are gone');
  assert.equal(harness.states[5], null, 'the one-shot focus is consumed after the studio opens it');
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
  const outer = harness.renderPage(); const inboxTab = outer.find((n) => n.props && n.props.role === 'tab' && text(n) === 'Inbox'); assert.ok(inboxTab); inboxTab.props.onClick();
  assert.equal(harness.states[0], 'inbox'); assert.equal(harness.states[5], null, 'manual tab switches clear the inbox focus target');
  harness.states.length = 7; // React unmounts the studio and its local hooks when the tab changes
  harness.states[1] = { status: 'ready', view: { enabled: true, view: 'inbox', data: { generatedAt: '2026-12-24T04:00:00.000Z', total: 1, items: [{ id: 'm-1', typeId: 'memory.fact', state: 'candidate', revision: 1, title: 'Candidate', theme: 'ops', excerpt: 'Review me', updatedAt: '2026-12-23T00:00:00.000Z', actions: ['promote'] }], experience: { total: 0, items: [], sources: [] } } }, error: null };
  const page = harness.renderPage(); const inboxHost = page.find((n) => n.type && n.type.name === 'InboxPanel'); assert.ok(inboxHost); const inboxTree = harness.renderChild(inboxHost); const inboxReviewer = inboxTree.find((n) => n.props && n.props['data-engram-reviewer'] !== undefined); assert.ok(inboxReviewer); assert.equal(inboxReviewer.props.value, 'alice', 'the inbox sees the same session reviewer');
  const inboxLabel = inboxTree.find((n) => n.type === 'label' && walk(n).some((c) => c.props && c.props['data-engram-reviewer'] !== undefined)); assert.ok(inboxLabel); assert.match(JSON.stringify(inboxLabel), /kept for this session/);
});

test('skill studio header distinguishes first capture from later manual revisions, renders history and uses the empty reviews copy', async () => {
  const fx = skillStudioFixtures();
  fx.details['auto-1'].history = [
    { revision: 1, state: 'draft', revHash: 'a'.repeat(64), actor: 'sleep-runtime', reason: 'sleep:batch-7', createdAt: '2026-12-24T02:15:00.000Z' },
    { revision: 2, state: 'active', revHash: 'a'.repeat(64), actor: 'alice', reason: 'approved', createdAt: '2026-12-24T02:16:00.000Z' },
    { revision: 3, state: 'draft', revHash: '9'.repeat(64), actor: 'skill-pack', reason: null, createdAt: '2026-12-24T02:30:00.000Z' },
  ];
  fx.details['auto-1'].reviews = [];
  const calls = []; const { harness, host, tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  const detail = tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.ok(detail);
  const header = walk(detail).find((n) => n.type === 'header'); assert.ok(header);
  const summary = walk(header).find((n) => n.props && n.props['data-engram-skill-origin-summary'] !== undefined); assert.ok(summary, 'the provenance summary is visible in the review header');
  const summaryText = JSON.stringify(summary);
  assert.match(summaryText, /First captured by sleep review/); assert.match(summaryText, /session-42/); assert.match(summaryText, /batch-7/); assert.match(summaryText, /Later revision #3/); assert.equal(/manual revision/i.test(summaryText), false, 'later revisions are not inferred from revHash differences');
  tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records').props.onClick(); const recordsTree = harness.renderChild(host); const recordsDetail = recordsTree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1');
  const history = walk(recordsDetail).find((n) => n.props && n.props['data-engram-skill-history'] !== undefined); assert.ok(history);
  const histText = JSON.stringify(history); for (const expected of ['#3', '#2', '#1', 'skill-pack', 'sleep-runtime', 'sleep:batch-7', 'alice']) assert.ok(histText.includes(expected), 'history renders ' + expected);
  assert.ok(histText.indexOf('#3') < histText.indexOf('#1'), 'history is shown newest first');
  const reviews = walk(recordsDetail).find((n) => n.props && n.props['data-engram-skill-reviews'] !== undefined); assert.ok(reviews); assert.match(JSON.stringify(reviews), /No reviews recorded yet/);
  const source = walk(recordsDetail).find((n) => n.props && n.props['data-engram-skill-source'] !== undefined); assert.ok(source); assert.ok(JSON.stringify(source).includes('session-42'));
});

test('skill studio shows unknown provenance as unknown instead of claiming a local manual source', async () => {
  const fx = skillStudioFixtures(); fx.details['auto-1'].provenance = { origin: 'unknown' };
  const calls = []; const { harness, host, tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  const detail = tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.ok(detail); const text = JSON.stringify(detail);
  assert.match(text, /Unknown source/); assert.match(text, /First origin unknown/); assert.equal(text.includes('Manual / local'), false); assert.equal(text.includes('Created locally'), false, 'unknown is never relabelled as local');
  tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records').props.onClick(); const records = harness.renderChild(host); const recordsDetail = records.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); assert.match(JSON.stringify(recordsDetail), /Origin could not be determined/);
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
  assert.ok(/\.ew-actionbar\s*\{[^}]*background:\s*var\(--eng-surface-1\)/.test(css), 'the action bar is opaque');
  assert.equal(/\.ew-confirmer\s*\{[^}]*position:\s*sticky/.test(css), false, 'the confirmation notice does not overlap the action bar');
});
test('controls marks dependency-blocked switches, toggles the requested value, and searches/filters by state', async () => {
  const calls=[]; const switches=[{id:'memory.pack',title:'Memory pack',owner:'memory-pack',default:true,enabled:false,override:false,dependsOn:[],effect:{frontend:'controls.memory.pack',backend:'memory-pack.enabled'}},{id:'memory.review',title:'Memory review',owner:'memory-pack',default:true,enabled:false,override:null,dependsOn:['memory.pack'],effect:{frontend:'controls.memory.review',backend:'memory-pack.review'}},{id:'sleep.runtime',title:'Sleep runtime',owner:'sleep-runtime',default:true,enabled:true,override:null,dependsOn:[],effect:{frontend:'controls.sleep.runtime',backend:'sleep-runtime.enabled'}}];
  const view={enabled:true,view:'controls',data:{generatedAt:'2026-12-24T04:00:00.000Z',enabled:1,disabled:2,switches}};
  const fetch=async(url,options={})=>{ calls.push({url:String(url),method:options.method||'GET',body:options.body}); if(String(url).startsWith('engram-api/view')) return {ok:true,status:200,json:async()=>({ok:true,view})}; if(url==='engram-api/command') return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; throw new Error('unexpected '+url); };
  const harness=uiHarness('controls',view,{fetch}); const host=harness.renderPage().find(n=>n.type&&n.type.name==='ControlsPanel'); let tree=harness.renderChild(host);
  let row=tree.find(n=>n.props&&n.props['data-engram-switch']==='memory.review'); assert.ok(row); assert.equal(row.props['data-engram-switch-state'],'blocked'); const rt=JSON.stringify(row); for(const expected of ['Blocked by dependency','Requested on','memory.pack · not active','blocked by dependency: memory.pack']) assert.ok(rt.includes(expected),'blocked row explains '+expected); assert.ok(rt.includes('memory-pack.review'));
  const sw=walk(row).find(n=>n.props&&n.props['data-engram-command']==='controls.setEnabled:memory.review'); assert.ok(sw); assert.equal(sw.props.role,'switch'); assert.equal(sw.props['aria-checked'],'true'); await sw.props.onClick(); await new Promise(r=>setTimeout(r,0));
  let posts=calls.filter(c=>c.url==='engram-api/command').map(c=>JSON.parse(c.body)); assert.deepEqual(posts[0],{action:'controls.setEnabled',input:{id:'memory.review',enabled:false}},'blocked requested-on switch must be turned off, not resent as enabled=true');
  let search=tree.find(n=>n.props&&n.props['data-engram-controls-search']!==undefined); assert.ok(search); search.props.onChange({target:{value:'sleep'}}); tree=harness.renderChild(host); assert.deepEqual(tree.filter(n=>n.props&&n.props['data-engram-switch']).map(n=>n.props['data-engram-switch']),['sleep.runtime']);
  search=tree.find(n=>n.props&&n.props['data-engram-controls-search']!==undefined); search.props.onChange({target:{value:'no-such-switch'}}); tree=harness.renderChild(host); assert.ok(tree.some(n=>n.props&&n.props['data-engram-controls-empty']==='filter'));
  tree.find(n=>n.props&&n.props['data-engram-controls-clear']!==undefined).props.onClick(); tree=harness.renderChild(host);
  tree.find(n=>n.props&&n.props['data-engram-controls-filter']==='blocked').props.onClick(); tree=harness.renderChild(host); assert.deepEqual(tree.filter(n=>n.props&&n.props['data-engram-switch']).map(n=>n.props['data-engram-switch']),['memory.review']);
  tree.find(n=>n.props&&n.props['data-engram-controls-filter']==='overridden').props.onClick(); tree=harness.renderChild(host); assert.deepEqual(tree.filter(n=>n.props&&n.props['data-engram-switch']).map(n=>n.props['data-engram-switch']),['memory.pack']);
});

test('skill dirty guard holds top tab switches and header refresh; busy disables both entry paths', async () => {
  const {harness,host,tree}=await openSkillStudio();
  tree.find(n=>n.props&&n.props['data-engram-skill-action']==='revise').props.onClick(); let t=harness.renderChild(host); const body=t.find(n=>n.props&&n.props['data-engram-skill-editor-field']==='body'); assert.ok(body); body.props.onChange({target:{value:'## Dirty edit'}}); t=harness.renderChild(host);
  let root=harness.renderPage(); let controlsTab=root.find(n=>n.props&&n.props.role==='tab'&&text(n)==='Controls'); assert.ok(controlsTab); controlsTab.props.onClick();
  assert.equal(harness.states[0],'skill-manager','dirty skill editor blocks top-tab switch'); assert.equal(harness.states[6].kind,'tab'); assert.equal(harness.states[6].id,'controls');
  root=harness.renderPage(); assert.ok(root.some(n=>n.props&&n.props['data-engram-nav-guard']==='tab'));
  const guardTabs=root.filter(n=>n.props&&n.props.role==='tab'); const activeGuardTab=guardTabs.find(n=>text(n)==='Skills'); assert.ok(activeGuardTab); assert.equal(activeGuardTab.props['aria-selected'],'true'); assert.equal(activeGuardTab.props.disabled,false,'the current tab stays legible during the guard'); assert.equal(guardTabs.filter(n=>n!==activeGuardTab).length,5); assert.ok(guardTabs.filter(n=>n!==activeGuardTab).every(n=>n.props.disabled===true));
  const guardDiscard=root.find(n=>n.props&&n.props['data-engram-nav-discard-yes']!==undefined); assert.ok(guardDiscard); assert.equal(guardDiscard.props.className.split(' ').includes('ew-btn-primary'),false); assert.ok(guardDiscard.props.className.split(' ').includes('ew-btn-danger'));
  const guardKeep=root.find(n=>n.props&&n.props['data-engram-nav-discard-no']!==undefined); assert.ok(guardKeep); assert.equal(guardKeep.props.autoFocus,true,'the safe cancel action receives initial focus'); assert.ok(guardKeep.props.className.split(' ').includes('ew-btn-primary')); guardKeep.props.onClick();
  assert.equal(harness.states[6],null); assert.equal(harness.states[0],'skill-manager');
  t=harness.renderChild(host); assert.ok(t.some(n=>n.props&&n.props['data-engram-skill-editor']==='revise'),'cancelling the guard keeps the dirty editor');
  root=harness.renderPage(); const refreshKeyBefore=harness.states[4]; root.find(n=>n.props&&n.props['data-engram-refresh']!==undefined).props.onClick(); assert.equal(harness.states[4],refreshKeyBefore,'dirty refresh is blocked'); assert.equal(harness.states[6].kind,'refresh');
  root=harness.renderPage(); assert.ok(root.some(n=>n.props&&n.props['data-engram-nav-guard']==='refresh')); root.find(n=>n.props&&n.props['data-engram-nav-discard-yes']!==undefined).props.onClick();
  assert.equal(harness.states[6],null); assert.equal(harness.states[4],refreshKeyBefore+1,'confirmed refresh proceeds'); t=harness.renderChild(host); assert.equal(t.some(n=>n.props&&n.props['data-engram-skill-editor']!==undefined),false,'confirmed refresh drops the discarded editor');
  const view={enabled:true,view:'controls',data:{generatedAt:'x',enabled:1,disabled:0,switches:[{id:'memory.pack',title:'Memory pack',owner:'memory-pack',default:true,enabled:true,override:null,dependsOn:[],effect:{frontend:'controls.memory.pack',backend:'memory-pack.enabled'}}]}};
  const busy=uiHarness('controls',view); let busyRoot=busy.renderPage(); busy.states[2]={status:'running',message:'working'}; busyRoot=busy.renderPage();
  const tabs=busyRoot.filter(n=>n.props&&n.props.role==='tab'); assert.equal(tabs.length,6); assert.ok(tabs.every(n=>n.props.disabled===true)); tabs.find(n=>text(n)==='Inbox').props.onClick(); assert.equal(busy.states[0],'controls','busy blocks top-tab switch even via stale click handler');
  const refresh=busyRoot.find(n=>n.props&&n.props['data-engram-refresh']!==undefined); assert.equal(refresh.props.disabled,true); refresh.props.onClick(); assert.equal(busy.states[4],0);
});

test('a command in flight cannot overwrite another tab with its stale fresh view', async () => {
  const calls=[]; let release=null; const pending=new Promise(r=>{release=r;}); const view={enabled:true,view:'controls',data:{generatedAt:'x',enabled:1,disabled:0,switches:[{id:'memory.pack',title:'Memory pack',owner:'memory-pack',default:true,enabled:true,override:null,dependsOn:[],effect:{frontend:'controls.memory.pack',backend:'memory-pack.enabled'}}]}}; let freshGets=0;
  const fetch=async(url,options={})=>{ calls.push({url:String(url),method:options.method||'GET'}); if(options.method==='POST') return await pending; if(String(url).startsWith('engram-api/view')){ freshGets+=1; return {ok:true,status:200,json:async()=>({ok:true,view:{enabled:true,view:'knowledge-tree',data:{themes:[],marker:'STALE_SHOULD_NOT_APPEAR'}}})}; } throw new Error('unexpected '+url); };
  const harness=uiHarness('controls',view,{fetch}); const host=harness.renderPage().find(n=>n.type&&n.type.name==='ControlsPanel'); const tree=harness.renderChild(host); const btn=tree.find(n=>n.props&&n.props['data-engram-command']==='controls.setEnabled:memory.pack'); const click=btn.props.onClick(); assert.equal(harness.states[2].status,'running');
  harness.states[0]='knowledge-tree'; harness.renderPage(); release({ok:true,status:200,json:async()=>({ok:true,result:{}})}); await click; await new Promise(r=>setTimeout(r,0));
  assert.equal(freshGets,0,'the stale tab does not even request its fresh view for the wrong active tab'); assert.equal(harness.states[1].view,view); assert.equal(harness.states[2].status,'idle');
});

test('command success followed by failed view reload is reported as refresh failure and keeps the old data', async () => {
  let posts=0; const view={enabled:true,view:'controls',data:{generatedAt:'x',enabled:1,disabled:0,switches:[{id:'memory.pack',title:'Memory pack',owner:'memory-pack',default:true,enabled:true,override:null,dependsOn:[],effect:{frontend:'controls.memory.pack',backend:'memory-pack.enabled'}}]}};
  const fetch=async(url,options={})=>{ if(options.method==='POST'){ posts+=1; return {ok:true,status:200,json:async()=>({ok:true,result:{}})}; } if(String(url).startsWith('engram-api/view')) return {ok:false,status:503,json:async()=>({ok:false,error:'view unavailable'})}; throw new Error('unexpected '+url); };
  const harness=uiHarness('controls',view,{fetch}); const host=harness.renderPage().find(n=>n.type&&n.type.name==='ControlsPanel'); let tree=harness.renderChild(host); await tree.find(n=>n.props&&n.props['data-engram-command']==='controls.setEnabled:memory.pack').props.onClick(); await new Promise(r=>setTimeout(r,0));
  assert.equal(posts,1); assert.equal(harness.states[2].status,'error'); const msg=harness.states[2].message; assert.match(msg,/could not be refreshed/i); assert.match(msg,/view unavailable/); assert.equal(/accepted/i.test(msg),false,'must not announce success after refresh failure'); assert.equal(harness.states[1].status,'ready'); assert.equal(harness.states[1].view,view); assert.match(String(harness.states[1].refreshError),/view unavailable/);
  const root=harness.renderPage(); assert.ok(root.some(n=>n.props&&n.props['data-engram-refresh-error']!==undefined)); const nextHost=root.find(n=>n.type&&n.type.name==='ControlsPanel'); tree=harness.renderChild(nextHost); const row=tree.find(n=>n.props&&n.props['data-engram-switch']==='memory.pack'); assert.equal(row.props['data-engram-switch-state'],'active','old state is shown unchanged, not an optimistic new state');
});

test('successful state-changing skill command clears an open editor and stale confirmation', async () => {
  const {harness,host,tree}=await openSkillStudio();
  tree.find(n=>n.props&&n.props['data-engram-skill-action']==='revise').props.onClick(); let t=harness.renderChild(host); assert.ok(t.some(n=>n.props&&n.props['data-engram-skill-editor']==='revise'));
  t.find(n=>n.props&&n.props['data-engram-skill-action']==='retire').props.onClick(); t=harness.renderChild(host); assert.equal(t.find(n=>n.props&&n.props['data-engram-skill-confirm']!==undefined).props['data-engram-skill-confirm'],'retire'); assert.ok(t.some(n=>n.props&&n.props['data-engram-skill-editor']==='revise'));
  const yes=t.find(n=>n.props&&n.props['data-engram-skill-confirm-yes']==='retire'); assert.ok(yes); await yes.props.onClick(); await new Promise(r=>setTimeout(r,0)); t=harness.renderChild(host);
  assert.equal(t.some(n=>n.props&&n.props['data-engram-skill-editor']!==undefined),false,'stale editor closed after the node changed state'); assert.equal(t.some(n=>n.props&&n.props['data-engram-skill-confirm']!==undefined),false,'stale confirmation closed');
});

test('skillFocus is consumed once so a later remount/refresh does not jump back to the old target', async () => {
  const fx=skillStudioFixtures(); const calls=[]; const harness=uiHarness('skill-manager',fx.view,{fetch:skillStudioFetch(fx,calls)}); harness.states[5]='manual-1';
  let host=harness.renderPage().find(n=>n.type&&n.type.name==='SkillStudioPanel'); assert.equal(host.props.focusId,'manual-1'); let t=harness.renderChild(host); harness.commit(); await new Promise(r=>setTimeout(r,0)); t=harness.renderChild(host);
  assert.equal(t.find(n=>n.props&&n.props['data-engram-skill-row']==='manual-1').props['aria-pressed'],'true'); assert.equal(harness.states[5],null,'focus was consumed by the first use');
  harness.states.length=7; harness.states[1]={status:'ready',view:fx.view,error:null}; host=harness.renderPage().find(n=>n.type&&n.type.name==='SkillStudioPanel'); assert.equal(host.props.focusId,null,'a remount receives no stale focus'); t=harness.renderChild(host);
  assert.equal(t.find(n=>n.props&&n.props['data-engram-skill-row']==='manual-1').props['aria-pressed'],'false'); assert.equal(t.find(n=>n.props&&n.props['data-engram-skill-row']==='auto-1').props['aria-pressed'],'true');
});

test('local provenance wording is neutral and does not call local records or revisions hand-made', async () => {
  const fx=skillStudioFixtures(); fx.details['auto-1'].provenance={origin:'local'}; const calls=[]; const {harness,host,tree}=await mountSkillStudio(fx,skillStudioFetch(fx,calls)); const detail=tree.find(n=>n.props&&n.props['data-engram-skill-detail']==='auto-1'); assert.ok(detail); const text=JSON.stringify(detail);
  assert.ok(text.includes('First created by hand or legacy local draft')); assert.equal(/latest manual revision/i.test(text),false);
  tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records').props.onClick(); const recordsTree=harness.renderChild(host); const recordsDetail=recordsTree.find(n=>n.props&&n.props['data-engram-skill-detail']==='auto-1'); assert.ok(JSON.stringify(recordsDetail).includes('Created locally by hand or a legacy local draft.'));
});

function hasTestAttr(node, key) { return !!(node && node.props && Object.prototype.hasOwnProperty.call(node.props, key)); }

test("runtime trace rows expose run duration, readable event labels with raw codes, processing time and data-as-of", () => {
  const view = traceUiFixture(); const now = new Date().toISOString();
  view.data.runs.push({ id: "run-running", kind: "manual", status: "running", startedAt: now, endedAt: null, error: null, stats: {} });
  view.data.runs.push({ id: "run-no-time", kind: "manual", status: "succeeded", startedAt: "not-a-date", endedAt: now, error: null, stats: {} });
  view.data.outbox.push({ id: "evt-edge", eventType: "edge.created", subjectId: "m-1", revision: 2, payload: {}, createdAt: now, processedAt: null });
  view.data.outbox.push({ id: "evt-revised", eventType: "node.revised", subjectId: "m-1", revision: 3, payload: {}, createdAt: now, processedAt: null });
  const harness = uiHarness("runtime-trace", view); const host = harness.renderPage().find((n) => n.type && n.type.name === "TracePanel"); const tree = harness.renderChild(host);
  const row = (id) => tree.find((n) => n.props && n.props["data-engram-run"] === id);
  const duration = (id) => walk(row(id)).find((n) => hasTestAttr(n, "data-engram-run-row-duration"));
  assert.equal(duration("run-fail").props["data-engram-run-row-duration"], "1250"); assert.ok(JSON.stringify(row("run-fail")).includes("1250 ms"));
  assert.equal(duration("run-ok").props["data-engram-run-row-duration"], "1000"); assert.equal(duration("run-old").props["data-engram-run-row-duration"], "10");
  assert.equal(duration("run-running").props["data-engram-run-row-duration"], "running"); assert.equal(duration("run-no-time").props["data-engram-run-row-duration"], "none");
  const asOf = tree.find((n) => hasTestAttr(n, "data-engram-trace-generated")); assert.ok(asOf); assert.ok(asOf.children.join(" ").includes("Data as of"));
  tree.find((n) => n.props && n.props["data-engram-trace-tab"] === "outbox").props.onClick(); const outboxTree = harness.renderChild(host);
  const ev1 = outboxTree.find((n) => n.props && n.props["data-engram-outbox-event"] === "evt-1"); const ev2 = outboxTree.find((n) => n.props && n.props["data-engram-outbox-event"] === "evt-2");
  assert.ok(JSON.stringify(ev1).includes("Node created")); assert.ok(JSON.stringify(ev1).includes("node.created"));
  assert.ok(JSON.stringify(ev2).includes("Node state changed")); assert.ok(JSON.stringify(ev2).includes("node.transitioned"));
  const evEdge = outboxTree.find((n) => n.props && n.props["data-engram-outbox-event"] === "evt-edge"); assert.ok(JSON.stringify(evEdge).includes("Relation created")); assert.ok(JSON.stringify(evEdge).includes("edge.created"));
  const evRevised = outboxTree.find((n) => n.props && n.props["data-engram-outbox-event"] === "evt-revised"); assert.ok(JSON.stringify(evRevised).includes("Node revised")); assert.ok(JSON.stringify(evRevised).includes("node.revised"));
  const proc1 = walk(ev1).find((n) => hasTestAttr(n, "data-engram-outbox-row-processed")); const proc2 = walk(ev2).find((n) => hasTestAttr(n, "data-engram-outbox-row-processed"));
  assert.equal(proc1.props["data-engram-outbox-row-processed"], "processed"); assert.ok(proc1.children.join(" ").includes("Processed")); assert.ok(/[0-9]/.test(proc1.children.join(" ")), "processed time is shown next to the label");
  assert.equal(proc2.props["data-engram-outbox-row-processed"], "pending"); assert.equal(proc2.children.join(" "), "Not processed yet");
  const zh = uiHarness("runtime-trace", view, {}, "zh"); const zhHost = zh.renderPage().find((n) => n.type && n.type.name === "TracePanel"); let zhTree = zh.renderChild(zhHost);
  assert.ok(JSON.stringify(zhTree).includes("数据截至")); zhTree.find((n) => n.props && n.props["data-engram-trace-tab"] === "outbox").props.onClick(); zhTree = zh.renderChild(zhHost);
  assert.ok(JSON.stringify(zhTree).includes("节点状态变更")); assert.ok(JSON.stringify(zhTree).includes("node.transitioned"));
});

test("controls Chinese copy distinguishes requested switches, overrides and dependency blocking", () => {
  const switches = [
    { id: "memory.pack", title: "Memory pack", owner: "memory-pack", default: true, enabled: false, override: false, dependsOn: [], effect: { frontend: "controls.memory.pack", backend: "memory-pack.enabled" } },
    { id: "memory.review", title: "Memory review", owner: "memory-pack", default: true, enabled: false, override: null, dependsOn: ["memory.pack"], effect: { frontend: "controls.memory.review", backend: "memory-pack.review" } },
    { id: "sleep.runtime", title: "Sleep runtime", owner: "sleep-runtime", default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: "controls.sleep.runtime", backend: "sleep-runtime.enabled" } },
  ];
  const view = { enabled: true, view: "controls", data: { generatedAt: "2026-12-24T04:00:00.000Z", enabled: 1, disabled: 2, switches } };
  const harness = uiHarness("controls", view, {}, "zh"); const host = harness.renderPage().find((n) => n.type && n.type.name === "ControlsPanel"); const tree = harness.renderChild(host);
  const row = (id) => tree.find((n) => n.props && n.props["data-engram-switch"] === id);
  const review = JSON.stringify(row("memory.review")); assert.ok(review.includes("已请求开启")); assert.ok(review.includes("未覆盖")); assert.ok(review.includes("已请求开启，被依赖阻塞：memory.pack"));
  assert.ok(JSON.stringify(row("memory.pack")).includes("已请求关闭")); assert.ok(JSON.stringify(row("sleep.runtime")).includes("已请求开启"));
});

test("knowledge map themes can be collapsed and expanded again", async () => {
  const fx = knowledgeUiFixture(); const { harness, host } = await mountKnowledge(fx); let tree = harness.renderChild(host);
  let theme = tree.find((n) => n.props && n.props["data-engram-tree-theme"] === "theme-work"); assert.ok(theme); assert.equal(theme.props["aria-expanded"], "true"); assert.ok(tree.some((n) => n.props && n.props["data-engram-tree-node"] === "old-1"));
  theme.props.onClick(); tree = harness.renderChild(host); theme = tree.find((n) => n.props && n.props["data-engram-tree-theme"] === "theme-work"); assert.equal(theme.props["aria-expanded"], "false");
  assert.equal(tree.some((n) => n.props && n.props["data-engram-tree-node"] === "old-1"), false, "collapsed theme nodes leave the directory");
  theme.props.onClick(); tree = harness.renderChild(host); theme = tree.find((n) => n.props && n.props["data-engram-tree-theme"] === "theme-work"); assert.equal(theme.props["aria-expanded"], "true"); assert.ok(tree.some((n) => n.props && n.props["data-engram-tree-node"] === "old-1"));
});

test("knowledge map shows a missing notice and falls back when the selected node disappears", async () => {
  const fx = knowledgeUiFixture(); const { harness, host } = await mountKnowledge(fx); let tree = harness.renderChild(host);
  assert.ok(tree.find((n) => n.props && n.props["data-engram-tree-detail"] === "old-1"));
  const next = JSON.parse(JSON.stringify(fx.base)); const work = next.data.themes.find((t) => t.themeId === "theme-work"); const group = work.children.find((c) => c.typeId === "memory.fact"); group.nodes = group.nodes.filter((n) => n.id !== "old-1"); group.count = group.nodes.length; work.count = work.children.reduce((s, c) => s + c.nodes.length, 0); next.data.totalNodes = 2;
  harness.states[1] = { status: "ready", view: next, error: null, tab: "knowledge-tree", refreshing: false, refreshError: null };
  const nextHost = harness.renderPage().find((n) => n.type && n.type.name === "KnowledgeTreePanel"); tree = harness.renderChild(nextHost);
  const missing = tree.find((n) => hasTestAttr(n, "data-engram-tree-missing")); assert.ok(missing); assert.equal(missing.props["data-engram-tree-missing"], "old-1"); assert.ok(JSON.stringify(missing).includes("no longer in the map"));
  assert.equal(tree.some((n) => n.props && n.props["data-engram-tree-detail"] === "old-1"), false);
  harness.commit(); await new Promise((r) => setTimeout(r, 0)); tree = harness.renderChild(nextHost);
  assert.ok(tree.some((n) => n.props && n.props["data-engram-tree-detail"] === "new-1"), "the first remaining visible node is loaded instead"); assert.ok(tree.some((n) => hasTestAttr(n, "data-engram-tree-missing")), "notice stays until the user chooses another node");
  tree.find((n) => n.props && n.props["data-engram-tree-node"] === "new-1").props.onClick(); tree = harness.renderChild(nextHost); assert.equal(tree.some((n) => hasTestAttr(n, "data-engram-tree-missing")), false);
});

test("knowledge map detail errors retry in place without reloading the map", async () => {
  const fx = knowledgeUiFixture(); let detailCalls = 0; const baseFetch = fx.fetch;
  fx.fetch = async (url) => { if (String(url).includes("nodeId=")) { detailCalls += 1; if (detailCalls === 1) return { ok: false, status: 503, json: async () => ({ ok: false, error: "detail unavailable" }) }; } return baseFetch(url); };
  const { harness, host } = await mountKnowledge(fx); let tree = harness.renderChild(host);
  const error = tree.find((n) => n.props && n.props["data-engram-tree-detail-status"] === "error"); assert.ok(error); assert.ok(JSON.stringify(error).includes("detail unavailable"));
  const retry = tree.find((n) => hasTestAttr(n, "data-engram-tree-detail-retry")); assert.ok(retry); assert.equal(retry.type, "button"); retry.props.onClick();
  tree = harness.renderChild(host); harness.commit(); await new Promise((r) => setTimeout(r, 0)); tree = harness.renderChild(host);
  assert.equal(detailCalls, 2); assert.ok(tree.find((n) => n.props && n.props["data-engram-tree-detail"] === "old-1")); assert.equal(tree.some((n) => n.props && n.props["data-engram-tree-detail-status"] === "error"), false);
});

test("inbox reviewer survives row changes, filters and automatic advancement after a decision", async () => {
  const m1 = { id: "m-1", typeId: "memory.fact", state: "candidate", revision: 4, title: "Candidate one", theme: "ops", themeId: "theme-work", excerpt: "First candidate", updatedAt: "2026-12-23T00:00:00.000Z", actions: ["promote", "reject"] };
  const m2 = { id: "m-2", typeId: "memory.fact", state: "candidate", revision: 3, title: "Candidate two", theme: "ops", themeId: "theme-work", excerpt: "Second candidate", updatedAt: "2026-12-23T00:00:01.000Z", actions: ["promote", "reject"] };
  const x1 = { id: "x-1", typeId: "experience.lesson", state: "candidate", revision: 1, title: "Candidate lesson", theme: "ops", themeId: "theme-ops", excerpt: "Third candidate", updatedAt: "2026-12-23T00:00:02.000Z", actions: ["verify"] };
  const view = { enabled: true, view: "inbox", data: { generatedAt: "2026-12-24T04:00:00.000Z", total: 3, items: [m1, m2, x1], experience: { total: 0, items: [], sources: [] } } }; const calls = [];
  const fetch = async (url, opts = {}) => { calls.push({ url: String(url), method: opts.method || "GET", body: opts.body }); if (String(url).startsWith("engram-api/view")) return { ok: true, status: 200, json: async () => ({ ok: true, view }) }; if (url === "engram-api/command") { const payload = JSON.parse(opts.body); if (payload.action === "memory.promote") { view.data.items = view.data.items.filter((i) => i.id !== payload.input.nodeId); view.data.total = view.data.items.length; } return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; } throw new Error("unexpected " + url); };
  const harness = uiHarness("inbox", view, { fetch }); let host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); let tree = harness.renderChild(host);
  tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.onChange({ target: { value: "alice" } }); host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); tree = harness.renderChild(host);
  assert.equal(harness.states[3], "alice"); assert.equal(tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.value, "alice");
  tree.find((n) => n.props && n.props["data-engram-inbox-item"] === "m-2").props.onClick(); tree = harness.renderChild(host);
  assert.equal(tree.find((n) => n.props && n.props["data-engram-inbox-detail"]).props["data-engram-inbox-detail"], "m-2"); assert.equal(harness.states[3], "alice"); assert.equal(tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.value, "alice");
  tree.find((n) => n.props && n.props["data-engram-inbox-filter"] === "experience.lesson").props.onClick(); tree = harness.renderChild(host);
  assert.equal(tree.find((n) => n.props && n.props["data-engram-inbox-detail"]).props["data-engram-inbox-detail"], "x-1"); assert.equal(harness.states[3], "alice");
  tree.find((n) => n.props && n.props["data-engram-inbox-filter"] === "all").props.onClick(); tree = harness.renderChild(host);
  assert.equal(tree.find((n) => n.props && n.props["data-engram-inbox-detail"]).props["data-engram-inbox-detail"], "m-2"); assert.equal(tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.value, "alice");
  tree.find((n) => n.props && n.props["data-engram-inbox-item"] === "m-1").props.onClick(); tree = harness.renderChild(host); const promote = tree.find((n) => n.props && n.props["data-engram-command"] === "memory.promote"); assert.ok(promote); assert.equal(promote.props.disabled, false);
  await promote.props.onClick(); await new Promise((r) => setTimeout(r, 0)); assert.equal(harness.states[1].view, view);
  host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); tree = harness.renderChild(host);
  const posts = calls.filter((c) => c.method === "POST").map((c) => JSON.parse(c.body)); assert.equal(posts.length, 1); assert.deepEqual(posts[0], { action: "memory.promote", input: { nodeId: "m-1", expectedRevision: 4, reviewer: "alice" } });
  assert.equal(tree.find((n) => n.props && n.props["data-engram-inbox-detail"]).props["data-engram-inbox-detail"], "m-2", "the queue advances after the accepted item leaves");
  assert.equal(harness.states[3], "alice"); assert.equal(tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.value, "alice", "automatic advancement keeps the explicit session reviewer");
});

test("a failed pending decision reports locally and keeps the reviewed item and inputs", async () => {
  const item = { id: "m-1", typeId: "memory.fact", state: "candidate", revision: 4, title: "Candidate", theme: "ops", excerpt: "Review me", updatedAt: "2026-12-23T00:00:00.000Z", actions: ["promote"] };
  const view = { enabled: true, view: "inbox", data: { generatedAt: "2026-12-24T04:00:00.000Z", total: 1, items: [item], experience: { total: 0, items: [], sources: [] } } }; let posts = 0;
  const fetch = async (url) => { if (String(url).startsWith("engram-api/view")) return { ok: true, status: 200, json: async () => ({ ok: true, view }) }; if (url === "engram-api/command") { posts += 1; return { ok: false, status: 422, json: async () => ({ ok: false, error: "transition refused" }) }; } throw new Error("unexpected " + url); };
  const harness = uiHarness("inbox", view, { fetch }); let host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); let tree = harness.renderChild(host);
  tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.onChange({ target: { value: "alice" } }); host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); tree = harness.renderChild(host);
  await tree.find((n) => n.props && n.props["data-engram-command"] === "memory.promote").props.onClick(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(posts, 1); assert.equal(harness.states[2].status, "error"); assert.equal(harness.states[1].view, view); assert.equal(harness.states[3], "alice");
  host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); tree = harness.renderChild(host);
  const error = tree.find((n) => n.props && n.props["data-engram-inbox-error"] === "m-1"); assert.ok(error); assert.equal(error.props.role, "alert"); assert.ok(JSON.stringify(error).includes("transition refused"));
  assert.ok(tree.find((n) => n.props && n.props["data-engram-inbox-detail"] === "m-1")); assert.equal(tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.value, "alice");
  tree.find((n) => n.props && n.props["data-engram-inbox-item"] === "m-1").props.onClick(); host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); tree = harness.renderChild(host);
  assert.equal(tree.some((n) => hasTestAttr(n, "data-engram-inbox-error")), false); assert.equal(harness.states[2].status, "idle"); assert.equal(tree.find((n) => n.props && n.props["data-engram-inbox-detail"]).props["data-engram-inbox-detail"], "m-1"); assert.equal(tree.find((n) => hasTestAttr(n, "data-engram-reviewer")).props.value, "alice");
});

test("a failed experience evidence submit reports locally and keeps the form and its values", async () => {
  const exp = { id: "exp-1", title: "Lesson one", state: "candidate", revision: 2, theme: "ops", themeId: "theme-ops", excerpt: "Candidate lesson", updatedAt: "2026-12-23T00:00:00.000Z", evidenceCount: 0, feedbackCount: 0, lastOutcome: null, evidence: [], feedback: [] };
  const view = { enabled: true, view: "inbox", data: { generatedAt: "2026-12-24T04:00:00.000Z", total: 0, items: [], experience: { total: 1, items: [exp], sources: [{ id: "src-1", kind: "conversation", uri: "session://a", title: "Session A", createdAt: "2026-12-23T00:00:00.000Z" }] } } }; let posts = 0;
  const fetch = async (url) => { if (String(url).startsWith("engram-api/view")) return { ok: true, status: 200, json: async () => ({ ok: true, view }) }; if (url === "engram-api/command") { posts += 1; return { ok: false, status: 422, json: async () => ({ ok: false, error: "evidence rejected" }) }; } throw new Error("unexpected " + url); };
  const harness = uiHarness("inbox", view, { fetch }); const host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); let tree = harness.renderChild(host);
  tree.find((n) => n.props && n.props["data-engram-inbox-tab"] === "library").props.onClick(); tree = harness.renderChild(host); tree.find((n) => n.props && n.props["data-engram-experience-action"] === "evidence").props.onClick(); tree = harness.renderChild(host);
  const excerpt = tree.find((n) => n.props && n.props["data-engram-experience-field"] === "excerpt"); assert.ok(excerpt); excerpt.props.onChange({ target: { value: "  Failed claim  " } }); tree = harness.renderChild(host);
  const submit = tree.find((n) => n.props && n.props["data-engram-command"] === "experience.attachEvidence"); assert.ok(submit); assert.equal(submit.props.disabled, false); await submit.props.onClick(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(posts, 1); assert.equal(harness.states[2].status, "error"); assert.equal(harness.states[1].view, view); assert.equal(exp.evidence.length, 0);
  const freshHost = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); tree = harness.renderChild(freshHost);
  const error = tree.find((n) => n.props && n.props["data-engram-experience-error"] === "exp-1"); assert.ok(error); assert.equal(error.props.role, "alert"); assert.ok(JSON.stringify(error).includes("evidence rejected"));
  const form = tree.find((n) => n.props && n.props["data-engram-experience-form"] === "evidence"); assert.ok(form); assert.equal(walk(form).find((n) => n.props && n.props["data-engram-experience-field"] === "excerpt").props.value, "  Failed claim  ");
  assert.ok(tree.find((n) => n.props && n.props["data-engram-experience-detail"] === "exp-1"));
});

test("inbox pending and experience theme pills use theme identity colors and evidence credits the actor", () => {
  const pending = { id: "m-1", typeId: "memory.fact", state: "candidate", revision: 1, title: "Candidate", theme: "ops", themeId: "theme-work", excerpt: "Review me", updatedAt: "2026-12-23T00:00:00.000Z", actions: ["promote"] };
  const exp = { id: "exp-1", title: "Lesson one", state: "active", revision: 2, theme: "ops", themeId: "theme-ops", excerpt: "Lesson excerpt", updatedAt: "2026-12-23T00:00:00.000Z", evidenceCount: 1, feedbackCount: 1, lastOutcome: "helped", evidence: [{ id: "e1", sourceId: "src-1", stance: "supports", excerpt: "It worked.", independenceKey: "team-a", actor: "alice", createdAt: "2026-12-23T00:00:00.000Z" }], feedback: [{ id: "f1", outcome: "helped", note: "Observed.", actor: "bob", createdAt: "2026-12-23T00:00:01.000Z" }] };
  const view = { enabled: true, view: "inbox", data: { generatedAt: "2026-12-24T04:00:00.000Z", total: 1, items: [pending], experience: { total: 1, items: [exp], sources: [{ id: "src-1", kind: "conversation", uri: "session://a", title: "Session A", createdAt: "2026-12-23T00:00:00.000Z" }] } } };
  const harness = uiHarness("inbox", view); const host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); let tree = harness.renderChild(host);
  const pendingPill = tree.find((n) => n.props && n.props["data-engram-inbox-theme"] === "m-1"); assert.ok(pendingPill); const pendingDot = walk(pendingPill).find((n) => hasTestAttr(n, "data-engram-theme-dot")); assert.ok(pendingDot); assert.ok(pendingDot.props.style.background);
  tree.find((n) => n.props && n.props["data-engram-inbox-tab"] === "library").props.onClick(); tree = harness.renderChild(host);
  const expPill = tree.find((n) => n.props && n.props["data-engram-experience-theme"] === "exp-1"); assert.ok(expPill); const expDot = walk(expPill).find((n) => hasTestAttr(n, "data-engram-theme-dot")); assert.ok(expDot); assert.ok(expDot.props.style.background);
  assert.notEqual(expDot.props.style.background, pendingDot.props.style.background, "the dot follows themeId even when the display theme label is the same");
  const ev = tree.find((n) => n.props && n.props["data-engram-evidence"] === "e1"); assert.ok(ev); const evText = JSON.stringify(ev); assert.ok(evText.includes("Recorded by")); assert.ok(evText.includes("alice")); assert.ok(evText.includes("Independence key"));
  const fb = tree.find((n) => n.props && n.props["data-engram-feedback"] === "f1"); assert.ok(fb); const fbText = JSON.stringify(fb); assert.ok(fbText.includes("Recorded by")); assert.ok(fbText.includes("bob"));
});

test("empty pending queue links to an existing experience library", () => {
  const exp = { id: "exp-1", title: "Lesson one", state: "candidate", revision: 1, theme: null, excerpt: "Lesson excerpt", updatedAt: "2026-12-23T00:00:00.000Z", evidenceCount: 0, feedbackCount: 0, lastOutcome: null, evidence: [], feedback: [] };
  const view = { enabled: true, view: "inbox", data: { generatedAt: "2026-12-24T04:00:00.000Z", total: 0, items: [], experience: { total: 2, items: [exp], sources: [] } } };
  const harness = uiHarness("inbox", view); const host = harness.renderPage().find((n) => n.type && n.type.name === "InboxPanel"); let tree = harness.renderChild(host);
  assert.ok(JSON.stringify(tree).includes("2 experiences are already available in the library.")); const cta = tree.find((n) => hasTestAttr(n, "data-engram-inbox-goto-library")); assert.ok(cta); assert.ok(JSON.stringify(cta).includes("Go to the experience library"));
  cta.props.onClick(); tree = harness.renderChild(host); assert.ok(tree.find((n) => n.props && n.props["data-engram-inbox-mode"] === "library")); assert.ok(tree.find((n) => n.props && n.props["data-engram-experience-detail"] === "exp-1"));
});

test("first-load skeleton keeps the active workbench title above its loading placeholders", () => {
  const harness = uiHarness("runtime-trace", { enabled: true, view: "runtime-trace", data: {} }); harness.states[1] = { status: "loading", view: null, error: null, tab: "runtime-trace", refreshing: false, refreshError: null }; const tree = harness.renderPage();
  assert.ok(tree.some((n) => n.props && n.props["data-engram-loading"] === "runtime-trace")); const title = tree.find((n) => n.type === "h2" && n.props.className === "wb-title"); assert.ok(title); assert.equal(title.children.join(""), "Runtime trace"); assert.ok(JSON.stringify(tree).includes("Loading…"));
});

test("skill editor invocation flags occupy the full grid row and keep each label on one line", async () => {
  const { harness, host, tree } = await openSkillStudio(); tree.find((n) => n.props && n.props["data-engram-skill-action"] === "revise").props.onClick(); const t = harness.renderChild(host);
  const flags = t.find((n) => n.type === "label" && walk(n).some((child) => child.props && child.props["data-engram-skill-editor-field"] === "disableModelInvocation")); assert.ok(flags); assert.ok(flags.props.className.split(" ").includes("ew-field-wide"));
  const nowrap = walk(flags).filter((n) => n.type === "span" && n.props && n.props.style && n.props.style.whiteSpace === "nowrap"); assert.equal(nowrap.length, 2); assert.ok(JSON.stringify(flags).includes("Available to the model")); assert.ok(JSON.stringify(flags).includes("Invocable by the user"));
});

test("an unmounted skill studio releases its stale dirty guard reference", async () => {
  const { harness, host, tree } = await openSkillStudio(); tree.find((n) => n.props && n.props["data-engram-skill-action"] === "revise").props.onClick(); let t = harness.renderChild(host); t.find((n) => n.props && n.props["data-engram-skill-editor-field"] === "body").props.onChange({ target: { value: "## Unsaved before leaving" } }); t = harness.renderChild(host);
  const guardRef = harness.refs.find((r) => r && r.current && r.current.owner && r.current.dirty === true); assert.ok(guardRef, "the dirty guard is published while editing");
  harness.states[0] = "controls"; harness.states[1] = { status: "ready", view: { enabled: true, view: "controls", data: { generatedAt: "x", enabled: 0, disabled: 0, switches: [] } }, error: null, tab: "controls", refreshing: false, refreshError: null }; harness.renderPage(); harness.commit();
  assert.equal(guardRef.current, null, "the unmount cleanup drops only the guard owned by that mount");
});

test("a ready workbench marked refreshing blocks top navigation, refresh retry and child commands", async () => {
  let posts = 0; const switches = [{ id: "memory.pack", title: "Memory pack", owner: "memory-pack", default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: "controls.memory.pack", backend: "memory-pack.enabled" } }];
  const view = { enabled: true, view: "controls", data: { generatedAt: "2026-12-24T04:00:00.000Z", enabled: 1, disabled: 0, switches } };
  const fetch = (url, opts = {}) => { if (opts.method === "POST") { posts += 1; return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }); } throw new Error("unexpected " + url); };
  const harness = uiHarness("controls", view, { fetch }); let root = harness.renderPage(); root.find((n) => hasTestAttr(n, "data-engram-refresh")).props.onClick(); assert.equal(harness.states[4], 1);
  harness.states[1] = { ...harness.states[1], refreshing: true, refreshError: null }; root = harness.renderPage(); assert.equal(harness.states[1].refreshing, true); assert.ok(root.some((n) => hasTestAttr(n, "data-engram-refreshing")));
  assert.equal(root.find((n) => hasTestAttr(n, "data-engram-client")).props["aria-busy"], "true");
  const tabs = root.filter((n) => n.props && n.props.role === "tab"); assert.equal(tabs.length, 6); assert.ok(tabs.every((n) => n.props.disabled === true)); const inboxTab = tabs.find((n) => text(n) === "Inbox"); inboxTab.props.onClick(); assert.equal(harness.states[0], "controls", "tabs are locked while the current view refreshes");
  const refresh = root.find((n) => hasTestAttr(n, "data-engram-refresh")); assert.equal(refresh.props.disabled, true); refresh.props.onClick(); assert.equal(harness.states[4], 1, "refresh cannot stack another load while refreshing");
  const host = root.find((n) => n.type && n.type.name === "ControlsPanel"); let tree = harness.renderChild(host); const sw = tree.find((n) => n.props && n.props["data-engram-command"] === "controls.setEnabled:memory.pack"); assert.ok(sw); assert.equal(sw.props.disabled, true); await sw.props.onClick(); await new Promise((r) => setTimeout(r, 0)); assert.equal(posts, 0, "a stale child click cannot post while refreshing"); assert.equal(harness.states[2].status, "idle");
  harness.states[1] = { ...harness.states[1], refreshing: false }; root = harness.renderPage(); const readyHost = root.find((n) => n.type && n.type.name === "ControlsPanel"); tree = harness.renderChild(readyHost); assert.equal(tree.find((n) => n.props && n.props["data-engram-command"] === "controls.setEnabled:memory.pack").props.disabled, false);
});

test("runtime trace outbox detail shows an em dash for null or undefined revision and labels createdAt in event rows", () => {
  const view = traceUiFixture();
  view.data.outbox.push({ id: "evt-rev-null", eventType: "node.revised", subjectId: "subject-null", revision: null, payload: { note: "NULL_REVISION_MARKER" }, createdAt: "2026-12-23T00:00:00.000Z", processedAt: null });
  view.data.outbox.push({ id: "evt-rev-missing", eventType: "node.created", subjectId: "subject-missing", payload: { note: "MISSING_REVISION_MARKER" }, createdAt: "2026-12-23T00:00:01.000Z", processedAt: "2026-12-23T00:01:00.000Z" });
  const harness = uiHarness("runtime-trace", view); const host = harness.renderPage().find((n) => n.type && n.type.name === "TracePanel"); let tree = harness.renderChild(host);
  tree.find((n) => n.props && n.props["data-engram-trace-tab"] === "outbox").props.onClick(); tree = harness.renderChild(host);
  const revisionOf = (detail) => walk(detail).find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, "data-engram-outbox-revision"));
  let detail = tree.find((n) => n.props && n.props["data-engram-outbox-detail"] === "evt-2"); assert.ok(detail); let rev = revisionOf(detail); assert.equal(rev.props["data-engram-outbox-revision"], "5"); assert.equal(rev.children.join(""), "#5", "a real revision keeps its number");
  for (const [id, marker] of [["evt-rev-null", "NULL_REVISION_MARKER"], ["evt-rev-missing", "MISSING_REVISION_MARKER"]]) {
    const row = tree.find((n) => n.props && n.props["data-engram-outbox-event"] === id); assert.ok(row);
    const created = walk(row).find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, "data-engram-outbox-row-created")); assert.ok(created); assert.ok(created.children.join(" ").startsWith("Created "), "event row createdAt is labelled: " + created.children.join(" ")); assert.ok(/[0-9]/.test(created.children.join(" ")));
    row.props.onClick(); tree = harness.renderChild(host); detail = tree.find((n) => n.props && n.props["data-engram-outbox-detail"] === id); assert.ok(detail); rev = revisionOf(detail); assert.ok(rev); assert.equal(rev.props["data-engram-outbox-revision"], "none"); assert.equal(rev.children.join(""), "—");
    const serialized = JSON.stringify(detail); assert.equal(serialized.includes("#null"), false); assert.equal(serialized.includes("#undefined"), false); assert.ok(serialized.includes(marker));
  }
  const zh = uiHarness("runtime-trace", view, {}, "zh"); const zhHost = zh.renderPage().find((n) => n.type && n.type.name === "TracePanel"); let zhTree = zh.renderChild(zhHost); zhTree.find((n) => n.props && n.props["data-engram-trace-tab"] === "outbox").props.onClick(); zhTree = zh.renderChild(zhHost);
  const zhNullRow = zhTree.find((n) => n.props && n.props["data-engram-outbox-event"] === "evt-rev-null"); assert.ok(zhNullRow); const zhCreated = walk(zhNullRow).find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, "data-engram-outbox-row-created")); assert.ok(zhCreated); assert.ok(zhCreated.children.join(" ").startsWith("创建于 "), "Chinese event row createdAt is labelled: " + zhCreated.children.join(" "));
  zhNullRow.props.onClick(); zhTree = zh.renderChild(zhHost); const zhDetail = zhTree.find((n) => n.props && n.props["data-engram-outbox-detail"] === "evt-rev-null"); assert.ok(zhDetail); const zhRev = revisionOf(zhDetail); assert.ok(zhRev); assert.equal(zhRev.children.join(""), "—"); assert.equal(JSON.stringify(zhDetail).includes("#null"), false); assert.ok(JSON.stringify(zhDetail).includes("NULL_REVISION_MARKER"));
});


function addSkillFixture(fx, item, over = {}) {
  const detail = { ...item, whenToUse: 'Use it when testing.', disableModelInvocation: false, userInvocable: true, body: 'Body for ' + item.name + '.', markdown: '---\nname: ' + item.name + '\n---\n\nBody for ' + item.name + '.', history: [{ revision: 1, state: item.state, revHash: item.revHash || '1'.repeat(64), actor: 'skill-pack', reason: null, createdAt: '2026-12-24T01:00:00.000Z' }], reviews: [], provenance: { origin: 'local', refs: {} }, ...over };
  fx.view.data.items.push(item); fx.details[item.id] = detail; fx.view.data.total = fx.view.data.items.length; return detail;
}

test('skill import dialog pastes SKILL.md as base64, selects the new draft and shows persistent warnings', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const md = ['---', 'name: "Imported via UI"', 'description: "Pasted into the dialog"', 'whenToUse: "When importing"', 'tags: ["ui", "import"]', 'author: "ignored"', '---', '', '## Imported body', ''].join('\n');
  const newItem = { id: 'imported-1', name: 'Imported via UI', description: 'Pasted into the dialog', state: 'draft', revision: 1, tags: ['ui', 'import'], revHash: '7'.repeat(64), files: [{ path: 'SKILL.md', sha256: '8'.repeat(64), size: 200, role: 'document' }], updatedAt: '2026-12-24T04:00:00.000Z', actions: ['activate', 'revise', 'retire'], origin: 'import' };
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const target = String(url); calls.push({ url: target, method: 'POST', body: options.body });
      const payload = JSON.parse(options.body); assert.equal(payload.action, 'skill.import');
      assert.deepEqual(Object.keys(payload.input).sort(), ['contentBase64', 'filename']);
      assert.equal(Buffer.from(payload.input.contentBase64, 'base64').toString('utf8'), md, 'the decoded bytes are exactly the pasted UTF-8 bytes');
      assert.equal(payload.input.filename, 'SKILL.md'); assert.equal(JSON.stringify(payload).includes('actor'), false, 'the browser never supplies an actor');
      addSkillFixture(fx, newItem, { whenToUse: 'When importing', body: '## Imported body', markdown: md, history: [{ revision: 1, state: 'draft', actor: 'skill-import', reason: 'import:sha256:' + 'f'.repeat(64) + ':filename=SKILL.md', createdAt: '2026-12-24T04:00:00.000Z' }], provenance: { origin: 'import', refs: { sourceHash: 'f'.repeat(64), filename: 'SKILL.md' } } });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { node: newItem, warnings: [{ severity: 'warning', code: 'SKILL_IMPORT_IGNORED_FIELD', field: 'author', line: 7, message: 'unknown frontmatter field was ignored: author' }] } }) };
    }
    return skillStudioFetch(fx, calls)(url, options);
  };
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick();
  let t = harness.renderChild(host); assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'the import dialog opens');
  t.find((n) => n.props && n.props['data-engram-import-tab'] === 'paste').props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.onChange({ target: { value: md } }); t = harness.renderChild(host);
  const submit = t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined); assert.ok(submit); assert.equal(submit.props.disabled, false);
  await submit.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false, 'success closes the dialog');
  assert.ok(t.some((n) => n.props && n.props['data-engram-import-notice'] !== undefined), 'success is announced');
  const warnings = t.find((n) => n.props && n.props['data-engram-import-warnings'] !== undefined); assert.ok(warnings, 'ignored-field warnings persist in the studio'); assert.match(JSON.stringify(warnings), /SKILL_IMPORT_IGNORED_FIELD/);
  const row = t.find((n) => n.props && n.props['data-engram-skill-row'] === 'imported-1'); assert.ok(row); assert.equal(row.props['aria-pressed'], 'true');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true');
  t.find((n) => n.props && n.props['data-engram-import-warnings-dismiss'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-warnings'] !== undefined), false);
});

test('skill import dialog shows typed diagnostics, keeps the input, and duplicate opens the existing skill in its own segment', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const existing = { id: 'existing-9', name: 'Recycled original', description: 'Already retired', state: 'retired', revision: 3, tags: [], revHash: '5'.repeat(64), files: [{ path: 'SKILL.md', sha256: '6'.repeat(64), size: 50, role: 'document' }], updatedAt: '2026-12-24T03:30:00.000Z', actions: ['restore'], origin: 'local' };
  addSkillFixture(fx, existing);
  let mode = 'invalid';
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      calls.push({ url: String(url), method: 'POST', body: options.body });
      if (mode === 'invalid') return { ok: false, status: 422, json: async () => ({ ok: false, error: 'SKILL_IMPORT_INVALID', details: { diagnostics: [{ severity: 'error', code: 'SKILL_FRONTMATTER_MISSING', message: 'frontmatter must start with --- and close with ---' }] } }) };
      return { ok: false, status: 409, json: async () => ({ ok: false, error: 'SKILL_IMPORT_DUPLICATE', details: { diagnostics: [], existing: { id: existing.id, name: existing.name, state: existing.state, revision: existing.revision } } }) };
    }
    return skillStudioFetch(fx, calls)(url, options);
  };
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); let t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-tab'] === 'paste').props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.onChange({ target: { value: 'not a skill yet' } }); t = harness.renderChild(host);
  await t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  const diagnostics = t.find((n) => n.props && n.props['data-engram-import-diagnostics'] !== undefined); assert.ok(diagnostics); assert.match(JSON.stringify(diagnostics), /SKILL_FRONTMATTER_MISSING/); assert.equal(diagnostics.props.role, 'alert');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.value, 'not a skill yet', 'invalid import keeps the pasted text in the dialog');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
  mode = 'duplicate';
  t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.onChange({ target: { value: 'already exists' } }); t = harness.renderChild(host);
  await t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  const duplicate = t.find((n) => n.props && n.props['data-engram-import-duplicate'] === 'existing-9'); assert.ok(duplicate, 'duplicate card names the existing skill'); assert.match(JSON.stringify(duplicate), /Recycled original/);
  t.find((n) => n.props && n.props['data-engram-import-open-existing'] === 'existing-9').props.onClick(); t = await settleStudio(harness, host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false, 'opening the existing skill closes the dialog');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'retired').props['aria-selected'], 'true', 'existing retired skill opens in the recycle bin segment');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'existing-9').props['aria-pressed'], 'true');
});

test('skill import file input sends the exact file bytes and guards oversized or multi-file selections locally', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const bytes = new TextEncoder().encode('---\nname: "From file"\ndescription: "File import"\n---\n\nFile body.\n');
  const newNode = { id: 'file-1', name: 'From file', description: 'File import', state: 'draft', revision: 1, tags: [], revHash: '4'.repeat(64), files: [{ path: 'SKILL.md', sha256: '3'.repeat(64), size: bytes.length, role: 'document' }], updatedAt: '2026-12-24T04:10:00.000Z', actions: ['activate', 'revise', 'retire'], origin: 'import' };
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      calls.push({ url: String(url), method: 'POST', body: options.body }); const payload = JSON.parse(options.body);
      assert.equal(Buffer.from(payload.input.contentBase64, 'base64').toString('utf8'), Buffer.from(bytes).toString('utf8'));
      assert.equal(payload.input.filename, 'from-file.md'); assert.equal(JSON.stringify(payload).includes('path'), false);
      addSkillFixture(fx, newNode, { body: 'File body.', markdown: Buffer.from(bytes).toString('utf8'), history: [{ revision: 1, state: 'draft', actor: 'skill-import', reason: 'import:sha256:' + 'a'.repeat(64) + ':filename=from-file.md', createdAt: '2026-12-24T04:10:00.000Z' }], provenance: { origin: 'import', refs: { sourceHash: 'a'.repeat(64), filename: 'from-file.md' } } });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { node: newNode, warnings: [] } }) };
    }
    return skillStudioFetch(fx, calls)(url, options);
  };
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); let t = harness.renderChild(host);
  const input = () => t.find((n) => n.props && n.props['data-engram-import-file'] !== undefined);
  await input().props.onChange({ target: { files: [{ name: 'missing.txt', arrayBuffer: async () => Buffer.from('x') }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-generic-error'] !== undefined), 'non-markdown file is rejected locally');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  await input().props.onChange({ target: { files: [{ name: 'too-big.md', arrayBuffer: async () => new Uint8Array(40961) }] } }); t = harness.renderChild(host);
  const tooBig = t.find((n) => n.props && n.props['data-engram-import-diagnostics'] !== undefined); assert.ok(tooBig); assert.match(JSON.stringify(tooBig), /40960/);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'oversized local file sends nothing');
  await input().props.onChange({ target: { files: [{ name: 'a.md', arrayBuffer: async () => Buffer.from('a') }, { name: 'b.md', arrayBuffer: async () => Buffer.from('b') }] } }); t = harness.renderChild(host);
  assert.match(JSON.stringify(t.find((n) => n.props && n.props['data-engram-import-generic-error'] !== undefined)), /exactly one/i); assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  await input().props.onChange({ target: { files: [{ name: 'from-file.md', arrayBuffer: async () => Buffer.from(bytes) }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-file-info'] !== undefined), 'file name and size are shown');
  const submit = t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined); assert.equal(submit.props.disabled, false);
  await submit.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1); assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'file-1').props['aria-pressed'], 'true');
});

test('skill file subtab is a read-only manifest text viewer with role, hash, errors and retry; script text is never executed', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const item = fx.view.data.items[0]; const detail = fx.details['auto-1']; const revHash = item.revHash;
  item.files = [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 24, role: 'document' }, { path: 'scripts/check.mjs', sha256: 'c'.repeat(64), size: 55, role: 'script' }, { path: 'scripts/big.txt', sha256: 'd'.repeat(64), size: 300000, role: 'script' }];
  detail.files = item.files;
  let bigReady = false;
  const fileMap = { 'SKILL.md': { path: 'SKILL.md', content: '## Release\n\nRead the document.', sha256: 'b'.repeat(64), size: 24, revHash, encoding: 'utf-8', role: 'document' }, 'scripts/check.mjs': { path: 'scripts/check.mjs', content: 'console.log("<script>alert(1)</script>");\n', sha256: 'c'.repeat(64), size: 55, revHash, encoding: 'utf-8', role: 'script' }, 'scripts/big.txt': { path: 'scripts/big.txt', content: 'BIG FILE TEXT', sha256: 'd'.repeat(64), size: 300000, revHash, encoding: 'utf-8', role: 'script' } };
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(String(url), 'http://local');
    if (options.method !== 'POST' && u.searchParams.get('name') === 'skill-manager' && u.searchParams.has('file')) {
      calls.push({ url: String(url), method: 'GET' }); const path = u.searchParams.get('file');
      if (path === 'scripts/big.txt' && !bigReady) return { ok: false, status: 413, json: async () => ({ ok: false, error: 'SKILL_FILE_TOO_LARGE', details: { path, size: 300000, sha256: 'd'.repeat(64), revHash, role: 'script', limit: 262144 } }) };
      const file = fileMap[path]; if (!file) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'SKILL_FILE_NOT_FOUND' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, file }) };
    }
    return skillStudioFetch(fx, calls)(url, options);
  };
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'files').props.onClick();
  let t = await settleStudio(harness, host);
  const files = t.filter((n) => n.props && n.props['data-engram-skill-file']); assert.deepEqual(files.map((n) => n.props['data-engram-skill-file']), ['SKILL.md', 'scripts/check.mjs', 'scripts/big.txt']);
  assert.equal(files.find((n) => n.props['data-engram-skill-file'] === 'SKILL.md').props['aria-selected'], 'true');
  let content = t.find((n) => n.props && n.props['data-engram-skill-file-content'] === 'SKILL.md'); assert.ok(content); assert.match(content.children.join(''), /Read the document/);
  const headText = JSON.stringify(t.find((n) => n.props && n.props['data-engram-skill-file-view'] === 'SKILL.md')); assert.match(headText, /Read-only · never executed/); assert.match(headText, /Skill document/);
  assert.equal(t.some((n) => n.type === 'button' && /^(Run|Execute)$/i.test((n.children || []).join(''))), false, 'there is no run button');
  t.find((n) => n.props && n.props['data-engram-skill-file'] === 'scripts/check.mjs').props.onClick(); t = await settleStudio(harness, host);
  content = t.find((n) => n.props && n.props['data-engram-skill-file-content'] === 'scripts/check.mjs'); assert.ok(content); assert.match(content.children.join(''), /<script>alert\(1\)<\/script>/); assert.equal(content.type, 'pre');
  t.find((n) => n.props && n.props['data-engram-skill-file'] === 'scripts/big.txt').props.onClick(); t = await settleStudio(harness, host);
  const errorNode = t.find((n) => n.props && n.props['data-engram-skill-file-error'] === 'SKILL_FILE_TOO_LARGE'); assert.ok(errorNode); assert.match(JSON.stringify(errorNode), /256 KiB/); assert.equal(t.some((n) => n.props && n.props['data-engram-skill-file-content'] !== undefined), false, 'too-large file shows no partial content');
  bigReady = true; t.find((n) => n.props && n.props['data-engram-skill-file-retry'] !== undefined).props.onClick(); t = await settleStudio(harness, host);
  content = t.find((n) => n.props && n.props['data-engram-skill-file-content'] === 'scripts/big.txt'); assert.ok(content); assert.equal(content.children.join(''), 'BIG FILE TEXT');
});


test('skill studio separates deprecated from retired, restores only from the recycle bin and labels the template as a local example', async () => {
  const fx = skillStudioFixtures();
  const deprecatedItem = { id: 'deprecated-1', name: 'Paused skill', description: 'Paused but kept', state: 'deprecated', revision: 2, tags: [], revHash: '1'.repeat(64), files: [{ path: 'SKILL.md', sha256: '2'.repeat(64), size: 80, role: 'document' }], updatedAt: '2026-12-24T02:05:00.000Z', actions: ['retire', 'revise'], origin: 'local' };
  const retiredItem = { id: 'retired-1', name: 'Recycled skill', description: 'Waiting in the recycle bin', state: 'retired', revision: 1, tags: [], revHash: '3'.repeat(64), files: [{ path: 'SKILL.md', sha256: '4'.repeat(64), size: 70, role: 'document' }], updatedAt: '2026-12-24T02:00:00.000Z', actions: ['restore'], origin: 'local' };
  addSkillFixture(fx, deprecatedItem, { history: [{ revision: 1, state: 'draft', actor: 'skill-pack', reason: null, createdAt: '2026-12-24T01:50:00.000Z' }, { revision: 2, state: 'deprecated', actor: 'skill-pack', reason: null, createdAt: '2026-12-24T02:05:00.000Z' }] });
  addSkillFixture(fx, retiredItem);
  const calls = []; const fetchImpl = skillStudioWriteFetch(fx, calls);
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  const tabs = tree.filter((n) => n.props && n.props['data-engram-skill-filter']); assert.deepEqual(tabs.map((n) => n.props['data-engram-skill-filter']), ['drafts', 'active', 'deprecated', 'retired', 'external']);
  const tabText = (key) => JSON.stringify(tabs.find((n) => n.props['data-engram-skill-filter'] === key)); assert.match(tabText('deprecated'), /Deprecated/); assert.match(tabText('retired'), /Recycle bin/);
  tree.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); let t = harness.renderChild(host);
  const template = t.find((n) => n.props && n.props['data-engram-skill-template'] !== undefined); assert.ok(template); assert.match(JSON.stringify(template), /local example template/i); assert.match(JSON.stringify(t.find((n) => n.props && n.props['data-engram-skill-template-hint'] !== undefined)), /not an import/i);
  template.props.onClick(); t = harness.renderChild(host); assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'the local template never calls skill.import or any command');
  t.find((n) => n.props && n.props['data-engram-skill-editor-cancel'] !== undefined).props.onClick(); t = harness.renderChild(host); t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'deprecated').props.onClick(); t = await settleStudio(harness, host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'deprecated-1')); assert.equal(t.some((n) => n.props && n.props['data-engram-skill-row'] === 'retired-1'), false, 'retired skills stay out of the deprecated segment');
  assert.match(JSON.stringify(t.find((n) => n.props && n.props['data-engram-skill-mode-notice'] === 'deprecated')), /not retrieved or injected/);
  t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'retired').props.onClick(); t = await settleStudio(harness, host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'retired-1')); assert.equal(t.some((n) => n.props && n.props['data-engram-skill-row'] === 'deprecated-1'), false);
  const retiredActions = t.filter((n) => n.props && n.props['data-engram-skill-action']).map((n) => n.props['data-engram-skill-action']); assert.deepEqual(retiredActions, ['restore'], 'the recycle bin only offers restore');
  assert.ok(t.some((n) => n.props && n.props['data-engram-skill-mode-notice'] === 'retired'));
  await t.find((n) => n.props && n.props['data-engram-skill-action'] === 'restore').props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true', 'restore follows the resulting draft state');
  const restoredRow = t.find((n) => n.props && n.props['data-engram-skill-row'] === 'retired-1'); assert.ok(restoredRow); assert.equal(restoredRow.props['aria-pressed'], 'true');
  const restorePost = calls.filter((c) => c.method === 'POST').find((c) => JSON.parse(c.body).action === 'skill.restore'); assert.ok(restorePost); assert.deepEqual(JSON.parse(restorePost.body).input, { nodeId: 'retired-1', expectedRevision: 1 });
  t = await settleStudio(harness, host);
  const actionsAfter = t.filter((n) => n.props && n.props['data-engram-skill-action']).map((n) => n.props['data-engram-skill-action']).sort(); assert.deepEqual(actionsAfter, ['activate', 'retire', 'revise']); assert.equal(t.find((n) => n.props && n.props['data-engram-skill-action'] === 'activate').props.disabled, true, 'restore returns to draft and needs a fresh reviewer approval');
  assert.equal(calls.some((c) => c.method === 'POST' && JSON.parse(c.body).action === 'skill.activate'), false);
  t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'retired').props.onClick(); t = await settleStudio(harness, host);
  assert.match(JSON.stringify(t.find((n) => n.props && n.props['data-engram-skill-list'])), /recycle bin is empty/i);
});

test('external skill UI shows roots, diagnostics, missing rows, shadow winner, invalid error and capability-gated actions', async () => {
  const fx = skillStudioFixtures(); const ext = fx.view.external;
  Object.assign(ext.entries[1], { description: 'Beta summary', whenToUse: 'Use beta when ready', kind: 'directory', rootIndex: 0, digest: 'a'.repeat(64), effective: true, disableModelInvocation: false, userInvocable: true, tags: ['beta'] });
  ext.entries.push({ id: '0:x', rootIndex: 0, kind: 'directory', displayPath: 'broken', status: 'invalid', effective: false, error: { code: 'SKILL_FRONTMATTER_MISSING', message: 'frontmatter must start with --- and close with ---' } });
  ext.roots = [{ index: 0, path: 'C:/ext-a', priority: 'highest' }, { index: 1, path: 'C:/ext-b', priority: 'lower' }];
  ext.missing = [{ id: '0:gone', rootIndex: 0, displayPath: 'gone', status: 'missing' }]; ext.diagnostics = [{ code: 'SYMLINK_SKIPPED', rootIndex: 0, path: 'bad-link' }]; ext.shadow = [{ id: '0:d', shadowedBy: '0:b', shadowedByName: 'Beta' }]; ext.actions = [];
  const { harness, host, tree } = await mountSkillStudio(fx, skillStudioFetch(fx, []));
  tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external').props.onClick(); let t = harness.renderChild(host);
  const attention = t.find((n) => n.props && n.props['data-engram-external-attention'] !== undefined); assert.ok(attention); const attentionText = JSON.stringify(attention); for (const expected of ['SYMLINK_SKIPPED', '0:x', '0:gone', 'SKILL_FRONTMATTER_MISSING']) assert.ok(attentionText.includes(expected), 'attention lists ' + expected);
  assert.match(JSON.stringify(t.find((n) => n.props && n.props['data-engram-external-roots'] !== undefined)), /C:\/ext-a.*C:\/ext-b/);
  const missingRow = t.find((n) => n.props && n.props['data-engram-external-missing'] === '0:gone'); assert.ok(missingRow); assert.equal(missingRow.type, 'div'); assert.equal(walk(missingRow).some((n) => n.props && (n.props['data-engram-command'] !== undefined || n.props['data-engram-external-id'] !== undefined)), false, 'missing rows are synthetic read-only rows with no actions');
  t.find((n) => n.props && n.type === 'button' && n.props['data-engram-external-item'] === '0:b').props.onClick(); t = harness.renderChild(host);
  let detail = t.find((n) => n.props && n.props['data-engram-external-detail'] === '0:b'); assert.ok(detail); let dtext = JSON.stringify(detail);
  for (const expected of ['Beta summary', 'Use beta when ready', 'C:/ext-a', 'Root #0', 'aaaaaaaaaaaa', 'directory', 'model Yes · user Yes']) assert.ok(dtext.includes(expected), 'external detail shows ' + expected);
  assert.equal(detail.find ? true : true, true);
  t.find((n) => n.props && n.type === 'button' && n.props['data-engram-external-item'] === '0:d').props.onClick(); t = harness.renderChild(host);
  detail = t.find((n) => n.props && n.props['data-engram-external-detail'] === '0:d'); assert.ok(detail); const shadow = walk(detail).find((n) => n.props && n.props['data-engram-external-shadow-note'] !== undefined); assert.ok(shadow); assert.match(JSON.stringify(shadow), /Beta/);
  const winner = walk(detail).find((n) => n.props && n.props['data-engram-external-shadow-winner'] === '0:b'); assert.ok(winner); winner.props.onClick(); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-external-detail'] === '0:b'), 'clicking the shadow winner selects it');
  t.find((n) => n.props && n.type === 'button' && n.props['data-engram-external-item'] === '0:x').props.onClick(); t = harness.renderChild(host);
  detail = t.find((n) => n.props && n.props['data-engram-external-detail'] === '0:x'); assert.ok(detail); const invalid = walk(detail).find((n) => n.props && n.props['data-engram-external-error'] === 'SKILL_FRONTMATTER_MISSING'); assert.ok(invalid); assert.equal(walk(detail).some((n) => n.props && n.props['data-engram-command'] !== undefined), false, 'invalid entries expose no command buttons');

  const capped = skillStudioFixtures(); capped.view.data.capabilities = { import: false, external: true, externalOverlay: false, externalFork: false }; const c = await mountSkillStudio(capped, skillStudioFetch(capped, []));
  assert.equal(c.tree.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.disabled, true); assert.ok(c.tree.find((n) => n.props && n.props['data-engram-skill-import-disabled'] !== undefined));
  c.tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external').props.onClick(); let ct = c.harness.renderChild(c.host);
  ct.find((n) => n.props && n.type === 'button' && n.props['data-engram-external-item'] === '0:b').props.onClick(); ct = c.harness.renderChild(c.host);
  const cd = ct.find((n) => n.props && n.props['data-engram-external-detail'] === '0:b'); assert.ok(cd); assert.equal(walk(cd).some((n) => n.props && n.props['data-engram-command'] !== undefined), false, 'overlay and fork switches hide all active-entry actions'); assert.match(JSON.stringify(ct.find((n) => n.props && n.props['data-engram-external-switch-note'] !== undefined)), /skill.external.overlay/);

  const off = skillStudioFixtures(); off.view.data.capabilities = { import: true, external: false, externalOverlay: true, externalFork: true }; const o = await mountSkillStudio(off, skillStudioFetch(off, []));
  o.tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external').props.onClick(); let ot = o.harness.renderChild(o.host);
  ot.find((n) => n.props && n.type === 'button' && n.props['data-engram-external-item'] === '0:b').props.onClick(); ot = o.harness.renderChild(o.host);
  const od = ot.find((n) => n.props && n.props['data-engram-external-detail'] === '0:b'); assert.ok(od); assert.equal(walk(od).some((n) => n.props && n.props['data-engram-command'] !== undefined), false); assert.match(JSON.stringify(ot.find((n) => n.props && n.props['data-engram-external-switch-note'] !== undefined)), /skill.external/);
});

test('origin labels distinguish fork, import and sleep field semantics without printing the dedupe hash; reviewer wording is a signature disclaimer', async () => {
  const forkFx = skillStudioFixtures(); forkFx.details['auto-1'].provenance = { origin: 'fork', refs: { externalId: '0:b' } };
  const fork = await mountSkillStudio(forkFx, skillStudioFetch(forkFx, [])); let detail = fork.tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); let text = JSON.stringify(detail);
  assert.match(text, /First copied from external skill 0:b/); assert.match(text, /Copied from external skill/);
  assert.match(text, /Reviewer signature \(not authenticated identity\)/);
  fork.tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records').props.onClick(); const forkRecords = fork.harness.renderChild(fork.host); const forkDetail = forkRecords.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); const forkText = JSON.stringify(forkDetail);
  assert.match(forkText, /Copied from external skill 0:b/); assert.match(forkText, /Reviewer names are user signatures, not verified login identities/); assert.match(forkText, /previous-reviewer/);

  const importFx = skillStudioFixtures(); const sourceHash = 'f'.repeat(64); importFx.details['auto-1'].provenance = { origin: 'import', refs: { sourceHash, filename: 'guide.md' } };
  const imp = await mountSkillStudio(importFx, skillStudioFetch(importFx, [])); detail = imp.tree.find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); text = JSON.stringify(detail);
  assert.match(text, /First imported from guide.md/); assert.match(text, /Imported from file/);
  imp.tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records').props.onClick(); const importRecords = imp.harness.renderChild(imp.host).find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); const importText = JSON.stringify(importRecords);
  assert.match(importText, /Imported from guide.md/); assert.ok(importText.includes('f'.repeat(16)));

  const sleepFx = skillStudioFixtures(); sleepFx.details['auto-1'].provenance = { origin: 'sleep', sourceId: 'session-9', batchId: 'batch-9', itemIndex: 2, status: 'duplicate', createdAt: '2026-12-24T02:15:00.000Z', dedupeKey: 'DEDUPE_SECRET_MARKER' };
  const sleep = await mountSkillStudio(sleepFx, skillStudioFetch(sleepFx, [])); sleep.tree.find((n) => n.props && n.props['data-engram-skill-subtab'] === 'records').props.onClick(); const sleepDetail = sleep.harness.renderChild(sleep.host).find((n) => n.props && n.props['data-engram-skill-detail'] === 'auto-1'); const sleepText = JSON.stringify(sleepDetail);
  assert.match(sleepText, /item #2/); assert.match(sleepText, /Duplicate hit pointing to an existing draft/); assert.equal(sleepText.includes('DEDUPE_SECRET_MARKER'), false, 'the raw dedupe hash is never displayed'); assert.match(sleepText, /No source excerpt was recorded/); assert.match(sleepText, /source session-9/);
});

test('dirty skill editor guard covers the import entry: cancelling preserves the edit and confirming clears it before the dialog opens', async () => {
  const { harness, host, tree } = await openSkillStudio();
  tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise').props.onClick();
  let t = harness.renderChild(host); const body = t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body'); assert.ok(body);
  body.props.onChange({ target: { value: '## Unsubmitted import guard edit' } }); t = harness.renderChild(host);
  const confirmNode = () => t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined);
  t.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(confirmNode().props['data-engram-skill-discard-confirm'], 'import-open');
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false, 'the import dialog waits for the dirty editor decision');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body').props.value, '## Unsubmitted import guard edit');
  t.find((n) => n.props && n.props['data-engram-skill-discard-no'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(confirmNode(), undefined, 'cancel drops only the queued import action');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body').props.value, '## Unsubmitted import guard edit', 'cancel keeps the dirty editor intact');
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false);
  t.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false, 'confirmation discards the editor before opening import');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'the queued import opens after confirmation');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-filename'] !== undefined).props.value, 'SKILL.md', 'the queued import starts with clean fields');
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined), false);
});

test('a successful import queues for the dirty editor guard; cancel keeps both editor and dialog, confirm applies warnings and selects the draft', async () => {
  const fx = skillStudioFixtures(); const calls = []; const md = ['---', 'name: "Guarded import"', 'description: "Imported while an editor is dirty"', '---', '', 'Guarded body.', ''].join('\n');
  const item = { id: 'guarded-import-1', name: 'Guarded import', description: 'Imported while an editor is dirty', state: 'draft', revision: 1, tags: [], revHash: '2'.repeat(64), files: [{ path: 'SKILL.md', sha256: '3'.repeat(64), size: 120, role: 'document' }], updatedAt: '2026-12-24T05:00:00.000Z', actions: ['activate', 'revise', 'retire'], origin: 'import' };
  let successes = 0;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      calls.push({ url: String(url), method: 'POST', body: options.body }); successes += 1;
      if (successes === 1) addSkillFixture(fx, item, { history: [{ revision: 1, state: 'draft', actor: 'skill-import', reason: 'import:sha256:' + 'a'.repeat(64) + ':filename=guarded.md', createdAt: '2026-12-24T05:00:00.000Z' }], provenance: { origin: 'import', refs: { sourceHash: 'a'.repeat(64), filename: 'guarded.md' } } });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { node: item, warnings: [{ severity: 'warning', code: 'SKILL_IMPORT_IGNORED_FIELD', field: 'author', line: 3, message: 'ignored author' }] } }) };
    }
    return skillStudioFetch(fx, calls)(url, options);
  };
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); let t = harness.renderChild(host);
  const staleField = t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name'); assert.ok(staleField);
  t.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined)); assert.equal(t.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false, 'clean editor is closed with the import entry');
  staleField.props.onChange({ target: { value: 'Unsaved guarded import editor' } }); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor'] !== undefined).props['data-engram-skill-editor-dirty'], 'true', 'a dirty editor coexists with the open dialog in this regression');
  t.find((n) => n.props && n.props['data-engram-import-tab'] === 'paste').props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.onChange({ target: { value: md } }); t = harness.renderChild(host);
  await t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1, 'the import POST already succeeded exactly once');
  let guard = t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined); assert.ok(guard); assert.equal(guard.props['data-engram-skill-discard-confirm'], 'import-success');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'the dialog waits for the editor decision');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Unsaved guarded import editor');
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-warnings'] !== undefined), false, 'success state is not applied before confirmation');
  t.find((n) => n.props && n.props['data-engram-skill-discard-no'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined), false);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Unsaved guarded import editor', 'cancel keeps the dirty editor and its text');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'cancel keeps the dialog');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.value, md, 'cancel keeps the original import input');
  await t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  guard = t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined); assert.ok(guard); assert.equal(guard.props['data-engram-skill-discard-confirm'], 'import-success');
  t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false, 'confirmation closes the dialog');
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false, 'confirmation discards the editor');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-warnings'] !== undefined), 'warnings apply after confirmation');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-notice'] !== undefined).props['aria-live'], 'polite');
  const row = t.find((n) => n.props && n.props['data-engram-skill-row'] === 'guarded-import-1'); assert.ok(row); assert.equal(row.props['aria-pressed'], 'true');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true');
});

test('duplicate import opening the existing skill goes through the dirty editor guard for both cancel and confirm', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const existing = { id: 'existing-9', name: 'Recycled original', description: 'Already retired', state: 'retired', revision: 3, tags: [], revHash: '5'.repeat(64), files: [{ path: 'SKILL.md', sha256: '6'.repeat(64), size: 50, role: 'document' }], updatedAt: '2026-12-24T03:30:00.000Z', actions: ['restore'], origin: 'local' };
  addSkillFixture(fx, existing);
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      calls.push({ url: String(url), method: 'POST', body: options.body });
      return { ok: false, status: 409, json: async () => ({ ok: false, error: 'SKILL_IMPORT_DUPLICATE', details: { diagnostics: [], existing: { id: existing.id, name: existing.name, state: existing.state, revision: existing.revision } } }) };
    }
    return skillStudioFetch(fx, calls)(url, options);
  };
  const { harness, host, tree } = await mountSkillStudio(fx, fetchImpl);
  tree.find((n) => n.props && n.props['data-engram-skill-new'] !== undefined).props.onClick(); let t = harness.renderChild(host);
  const staleField = t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name'); assert.ok(staleField);
  t.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); t = harness.renderChild(host);
  staleField.props.onChange({ target: { value: 'Unsaved duplicate-open editor' } }); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-tab'] === 'paste').props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.onChange({ target: { value: 'already exists' } }); t = harness.renderChild(host);
  await t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-duplicate'] === 'existing-9'));
  t.find((n) => n.props && n.props['data-engram-import-open-existing'] === 'existing-9').props.onClick(); t = harness.renderChild(host);
  let guard = t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined); assert.ok(guard, 'open existing must not bypass the dirty editor guard'); assert.equal(guard.props['data-engram-skill-discard-confirm'], 'import-existing');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'dialog stays until the editor decision');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Unsaved duplicate-open editor');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true', 'mode does not switch before confirmation');
  t.find((n) => n.props && n.props['data-engram-skill-discard-no'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined), false);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'name').props.value, 'Unsaved duplicate-open editor', 'cancel keeps the editor text');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'cancel keeps the duplicate dialog');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-duplicate'] === 'existing-9'), 'cancel keeps the duplicate error/card');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'drafts').props['aria-selected'], 'true');
  t.find((n) => n.props && n.props['data-engram-import-open-existing'] === 'existing-9').props.onClick(); t = harness.renderChild(host);
  guard = t.find((n) => n.props && n.props['data-engram-skill-discard-confirm'] !== undefined); assert.ok(guard); assert.equal(guard.props['data-engram-skill-discard-confirm'], 'import-existing');
  t.find((n) => n.props && n.props['data-engram-skill-discard-yes'] !== undefined).props.onClick(); t = await settleStudio(harness, host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false, 'confirmation closes the duplicate dialog');
  assert.equal(t.some((n) => n.props && n.props['data-engram-skill-editor'] !== undefined), false, 'confirmation discards the editor');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-filter'] === 'retired').props['aria-selected'], 'true');
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-row'] === 'existing-9').props['aria-pressed'], 'true');
});

test('choosing a rejected or superseded import file clears the previous bytes and a stale async read cannot restore them', async () => {
  const fx = skillStudioFixtures(); const calls = []; const goodBytes = new TextEncoder().encode('---\nname: "Good"\ndescription: "Good file"\n---\n\nGood body.\n');
  const { harness, host, tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  tree.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined).props.onClick(); let t = harness.renderChild(host);
  const fileInput = () => t.find((n) => n.props && n.props['data-engram-import-file'] !== undefined);
  await fileInput().props.onChange({ target: { files: [{ name: 'good.md', arrayBuffer: async () => goodBytes }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-file-info'] !== undefined)); assert.equal(t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.disabled, false);
  await fileInput().props.onChange({ target: { files: [{ name: 'wrong.txt', arrayBuffer: async () => Buffer.from('not markdown') }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-generic-error'] !== undefined));
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-file-info'] !== undefined), false, 'bad file clears the old selected file');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-filename'] !== undefined).props.value, 'SKILL.md');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.disabled, true, 'old bytes cannot be submitted after a rejected file');
  await fileInput().props.onChange({ target: { files: [{ name: 'good.md', arrayBuffer: async () => goodBytes }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-file-info'] !== undefined));
  await fileInput().props.onChange({ target: { files: [{ name: 'too-big.md', arrayBuffer: async () => new Uint8Array(40961) }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-diagnostics'] !== undefined));
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-file-info'] !== undefined), false, 'oversized replacement clears the old file');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.disabled, true);
  let releaseSlow; const slowBytes = new Promise((resolve) => { releaseSlow = resolve; });
  const slowRead = fileInput().props.onChange({ target: { files: [{ name: 'slow-good.md', arrayBuffer: () => slowBytes }] } });
  t = harness.renderChild(host);
  await fileInput().props.onChange({ target: { files: [{ name: 'bad.txt', arrayBuffer: async () => Buffer.from('x') }] } }); t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-generic-error'] !== undefined));
  releaseSlow(goodBytes); await slowRead; t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-file-info'] !== undefined), false, 'stale read completion cannot resurrect an earlier file');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-filename'] !== undefined).props.value, 'SKILL.md');
  assert.equal(t.find((n) => n.props && n.props['data-engram-import-submit'] !== undefined).props.disabled, true);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
});

test('import dialog initially focuses its container, loops Tab and Shift+Tab, handles Escape through the document even outside focus, and restores focus to its trigger', async () => {
  const fx = skillStudioFixtures(); const calls = [];
  const { harness, host, tree } = await mountSkillStudio(fx, skillStudioFetch(fx, calls));
  const doc = harness.document;
  const added = []; doc.addEventListener = (type, fn) => { if (type === 'keydown') added.push(fn); }; doc.removeEventListener = (type, fn) => { const index = added.indexOf(fn); if (index >= 0) added.splice(index, 1); };
  const triggerNode = tree.find((n) => n.props && n.props['data-engram-skill-import-open'] !== undefined); assert.ok(triggerNode);
  const triggerEl = { name: 'trigger', focused: 0, focus() { doc.activeElement = this; this.focused += 1; } }; triggerNode.props.ref.current = triggerEl; doc.activeElement = triggerEl;
  triggerNode.props.onClick(); let t = harness.renderChild(host);
  let dialogNode = t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined); assert.ok(dialogNode); assert.equal(dialogNode.props.tabIndex, -1, 'dialog container is programmatically focusable as initial focus');
  const makeFocusable = (name) => ({ name, disabled: false, hidden: false, focused: 0, getAttribute() { return null; }, focus() { doc.activeElement = this; this.focused += 1; } });
  const first = makeFocusable('tab'); const middle = makeFocusable('filename'); const last = makeFocusable('submit'); const focusables = [first, middle, last];
  const dialogEl = { name: 'dialog', focused: 0, focus() { doc.activeElement = this; this.focused += 1; }, querySelectorAll(selector) { assert.match(selector, /button:not/); return focusables; }, contains(target) { return target === this || focusables.includes(target); } };
  dialogNode.props.ref.current = dialogEl; harness.commit();
  assert.equal(doc.activeElement, dialogEl, 'initial focus moves into the dialog container');
  assert.equal(added.length, 1, 'document keydown listener is active while open');
  const press = (key, shiftKey = false) => { let prevented = 0; dialogNode.props.onKeyDown({ key, shiftKey, preventDefault() { prevented += 1; } }); assert.equal(prevented, 1); };
  press('Tab'); assert.equal(doc.activeElement, first); press('Tab'); assert.equal(doc.activeElement, middle); press('Tab'); assert.equal(doc.activeElement, last); press('Tab'); assert.equal(doc.activeElement, first, 'Tab wraps from last to first');
  press('Tab', true); assert.equal(doc.activeElement, last, 'Shift+Tab wraps from first to last'); press('Tab', true); assert.equal(doc.activeElement, middle);
  doc.activeElement = dialogEl; press('Tab', true); assert.equal(doc.activeElement, last, 'Shift+Tab from the initial dialog container enters at the end'); press('Tab'); assert.equal(doc.activeElement, first);
  t.find((n) => n.props && n.props['data-engram-import-tab'] === 'paste').props.onClick(); t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-import-paste'] !== undefined).props.onChange({ target: { value: 'dirty import text' } }); t = harness.renderChild(host);
  const outside = { name: 'outside' }; doc.activeElement = outside; let prevented = 0;
  added[0]({ key: 'Escape', target: outside, preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1, 'document-level Escape works even when focus is outside the dialog');
  t = harness.renderChild(host);
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), 'dirty Escape does not close immediately');
  assert.ok(t.find((n) => n.props && n.props['data-engram-import-discard'] !== undefined), 'dirty Escape asks for confirmation');
  t.find((n) => n.props && n.props['data-engram-import-discard-no'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-discard'] !== undefined), false); assert.ok(t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined));
  dialogNode = t.find((n) => n.props && n.props['data-engram-import-dialog'] !== undefined);
  let keyPrevented = 0; dialogNode.props.onKeyDown({ key: 'Escape', preventDefault() { keyPrevented += 1; } }); assert.equal(keyPrevented, 1, 'dialog-level Escape also works while focused inside');
  t = harness.renderChild(host); assert.ok(t.find((n) => n.props && n.props['data-engram-import-discard'] !== undefined));
  t.find((n) => n.props && n.props['data-engram-import-discard-yes'] !== undefined).props.onClick(); t = harness.renderChild(host);
  assert.equal(t.some((n) => n.props && n.props['data-engram-import-dialog'] !== undefined), false);
  harness.commit();
  assert.equal(doc.activeElement, triggerEl, 'closing restores focus to the import trigger button');
  assert.equal(triggerEl.focused, 1); assert.equal(added.length, 0, 'the document keydown listener is removed on close');
});

test('the shadow winner link clears an active search that filtered the winner out, so the winner actually becomes selected', async () => {
  const fx = skillStudioFixtures(); const { harness, host, tree } = await mountSkillStudio(fx, skillStudioFetch(fx, []));
  tree.find((n) => n.props && n.props['data-engram-skill-filter'] === 'external').props.onClick(); let t = harness.renderChild(host);
  t.find((n) => n.props && n.props['data-engram-skill-search'] !== undefined).props.onChange({ target: { value: '0:d' } }); t = harness.renderChild(host);
  const shadowDetail = t.find((n) => n.props && n.props['data-engram-external-detail'] === '0:d'); assert.ok(shadowDetail);
  assert.equal(t.some((n) => n.props && n.props['data-engram-external-item'] === '0:b'), false, 'search hides the active winner row');
  const winner = walk(shadowDetail).find((n) => n.props && n.props['data-engram-external-shadow-winner'] === '0:b'); assert.ok(winner);
  winner.props.onClick(); t = harness.renderChild(host);
  assert.equal(t.find((n) => n.props && n.props['data-engram-skill-search'] !== undefined).props.value, '', 'search is cleared before selecting the winner');
  const winnerDetail = t.find((n) => n.props && n.props['data-engram-external-detail'] === '0:b'); assert.ok(winnerDetail, 'winner detail is selected after clearing the search');
  assert.equal(t.find((n) => n.props && n.props['data-engram-external-item'] === '0:b').props['aria-pressed'], 'true');
});

test('M7 rule inbox is labelled 规则, counted/filterable, gates rule.activate on a reviewer and sends the reviewer only on activation', async () => {
  const calls = [];
  const digest = 'a'.repeat(64);
  const rule = { id: 'rule-1', typeId: 'rule.directive', schemaVersion: 2, state: 'draft', revision: 1, title: '条件规则', text: '用户明确要求：只要发现错误，就必须立即纠正。', excerpt: '用户明确要求：只要发现错误，就必须立即纠正。', scope: 'project', environment: 'production', conditional: true, validFrom: null, validUntil: null, updatedAt: '2026-12-26T00:00:00.000Z', actions: ['activate', 'retire'], confirmationDigest: digest, confirmation: null, recall: { positions: ['task-before'], text: '回答前检查纠错规则' }, recallTier: 'large', proposedRecall: null, evidence: [], supportCount: 0, conflictsWith: [], duplicateOf: null, origin: 'user-manual', approvalBlockedReasons: [] };
  const view = { enabled: true, view: 'inbox', data: { generatedAt: '2026-12-26T00:00:00.000Z', total: 1, items: [{ id: 'rule-1', typeId: 'rule.directive', state: 'draft', revision: 1, title: '条件规则', excerpt: '用户明确要求：只要发现错误，就必须立即纠正。', theme: null, updatedAt: '2026-12-26T00:00:00.000Z', actions: ['activate', 'retire'] }], experience: { total: 0, items: [], sources: [] }, rules: { total: 1, counts: { draft: 1, active: 0, superseded: 0, retired: 0 }, state: null, items: [rule], capabilities: { canActivate: true, canRetire: true } } } };
  const fetch = async (url, opts = {}) => { calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body }); if (String(url).startsWith('engram-api/view')) return { ok: true, status: 200, json: async () => ({ ok: true, view }) }; if (url === 'engram-api/command') return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; throw new Error('unexpected ' + url); };
  const harness = uiHarness('inbox', view, { fetch }, 'zh');
  let tree = harness.renderChild(harness.renderPage().find((node) => node.type && node.type.name === 'InboxPanel'));
  const filter = tree.find((node) => node.props && node.props['data-engram-inbox-filter'] === 'rule.directive');
  assert.ok(filter); assert.ok(filter.children.join(' ').includes('规则 1'));
  assert.ok(tree.some((node) => node.props && node.props['data-engram-inbox-item'] === 'rule-1'));
  assert.equal(tree.some((node) => node.props && node.props['data-engram-command'] === 'rule.activate'), false, 'the pending excerpt is not an approval control');
  assert.ok(tree.find((node) => node.props && node.props['data-engram-inbox-detail'] === 'rule-1').children.length > 0);
  const open = tree.find((node) => node.props && node.props['data-engram-open-rule-review'] === 'rule-1'); assert.ok(open);
  open.props.onClick();
  tree = harness.renderChild(harness.renderPage().find((node) => node.type && node.type.name === 'InboxPanel'));
  assert.equal(tree.find((node) => node.props && node.props['data-engram-inbox-tab'] === 'rules').props['aria-selected'], 'true');
  let activate = tree.find((node) => node.props && node.props['data-engram-rule-confirm-open'] === 'rule-1');
  assert.ok(activate); assert.equal(activate.props.disabled, true, 'rule activation requires a named reviewer');
  const reviewer = tree.find((node) => node.props && Object.prototype.hasOwnProperty.call(node.props, 'data-engram-reviewer') && node.type === 'input');
  assert.ok(reviewer);
  reviewer.props.onChange({ target: { value: 'alice' } });
  tree = harness.renderChild(harness.renderPage().find((node) => node.type && node.type.name === 'InboxPanel'));
  activate = tree.find((node) => node.props && node.props['data-engram-rule-confirm-open'] === 'rule-1');
  assert.equal(activate.props.disabled, false);
  activate.props.onClick();
  tree = harness.renderChild(harness.renderPage().find((node) => node.type && node.type.name === 'InboxPanel'));
  const accept = tree.find((node) => node.props && node.props['data-engram-rule-confirm-accept'] === 'rule-1');
  assert.ok(accept, 'the second click opens an inline snapshot confirmation');
  assert.equal(calls.some((call) => call.url === 'engram-api/command'), false, 'opening confirmation does not post');
  await accept.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const post = calls.find((call) => call.url === 'engram-api/command');
  assert.ok(post);
  assert.deepEqual(JSON.parse(post.body), { action: 'rule.activate', input: { nodeId: 'rule-1', expectedRevision: 1, confirmationDigest: digest, reviewer: 'alice' } });
  assert.equal(harness.states[3], 'alice', 'reviewer stays in shared session state');
});

test('M7 knowledge detail shows the rule label and conditional/validity metadata in Chinese without data.kind', async () => {
  const data = { title: '条件规则', text: '用户明确要求：只要发现错误，就必须立即纠正。', scope: 'project', environment: 'production', validFrom: '2026-12-26T00:00:00Z', validUntil: '2027-12-26T00:00:00Z', conditional: true };
  const detail = { id: 'rule-1', typeId: 'rule.directive', schemaVersion: 1, state: 'draft', revision: 1, title: data.title, theme: 'work', themeId: 'theme-work', shape: 'tetrahedron', updatedAt: '2026-12-26T00:00:00.000Z', data, relations: [] };
  const view = { enabled: true, view: 'knowledge-tree', data: { generatedAt: '2026-12-26T00:00:00.000Z', totalThemes: 1, totalNodes: 1, totalEdges: 0, themes: [{ themeId: 'theme-work', theme: 'work', label: 'Work', count: 1, children: [{ typeId: 'rule.directive', label: 'rule', shape: 'tetrahedron', count: 1, nodes: [{ id: 'rule-1', title: '条件规则', state: 'draft', revision: 1 }] }] }], edges: [] } };
  const fetch = async (url) => { assert.ok(String(url).startsWith('engram-api/view?name=knowledge-tree')); return { ok: true, status: 200, json: async () => ({ ok: true, view: { enabled: true, data: { detail } } }) }; };
  const harness = uiHarness('knowledge-tree', view, { fetch }, 'zh');
  const host = harness.renderPage().find((node) => node.type && node.type.name === 'KnowledgeTreePanel'); assert.ok(host);
  let tree = harness.renderChild(host); harness.commit(); await new Promise((resolve) => setTimeout(resolve, 0)); tree = harness.renderChild(host);
  const filter = tree.find((node) => node.props && node.props['data-engram-tree-type'] === 'rule.directive');
  assert.ok(filter); assert.ok(filter.children.join(' ').includes('规则 1'));
  const node = tree.find((item) => item.props && item.props['data-engram-tree-detail'] === 'rule-1'); assert.ok(node);
  const text = JSON.stringify(node);
  for (const expected of ['规则', '条件规则', '适用环境', 'production', '生效时间', '失效时间', '需人工复核']) assert.ok(text.includes(expected), 'rule detail includes ' + expected);
  assert.equal(JSON.stringify(detail.data).includes('kind'), false);
  assert.equal(data.kind, undefined);
});

test('M7 star legend lists the rule label with its linear type icon alongside the other types and no unicode glyphs', async () => {
  const view = starView();
  view.data.nodes.push({ id: 'rule-1', typeId: 'rule.directive', schemaVersion: 1, state: 'active', revision: 1, title: '规则节点', theme: 'work', themeId: 'theme-work', shape: 'tetrahedron', updatedAt: '2026-12-26T00:00:00.000Z' });
  const h = starShellHarness(view, { locale: 'zh' }); await h.open();
  const legend = h.ovTree.find((node) => node.props && node.props['data-engram-star-types'] !== undefined); assert.ok(legend);
  const text = JSON.stringify(legend);
  for (const expected of ['记忆', '经验', '技能', '规则']) assert.ok(text.includes(expected), 'star legend includes ' + expected);
  for (const [typeId, label] of [['memory.fact', '记忆'], ['experience.lesson', '经验'], ['skill.entry', '技能'], ['rule.directive', '规则']]) { assert.ok(text.includes('"typeId":"' + typeId + '"'), label + ' legend renders a ShapeGlyph for its type'); assert.ok(text.includes(label), 'legend label ' + label); }
  for (const glyph of ['◆', '▣', '⬢', '⚖', '✦']) assert.equal(text.includes(glyph), false, 'star legend has no unicode symbol ' + glyph);
  assert.equal(text.includes('#fbbf24'), false, 'rule legend introduces no separate layer-color design');
});

test('m8-P1 controls renders Chinese two/three-level collapsible switch groups with counts and unchanged rows', () => {
  const mk = (id, title, group, extra = {}) => ({ id, title, owner: 'owner', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.' + id, backend: id + '.enabled' }, group, ...extra });
  const switches = [
    mk('memory.pack', '记忆包', '知识处理/记忆'),
    mk('memory.capture', '记忆采集', '知识处理/记忆'),
    mk('skill.pack', '技能包', '知识处理/技能'),
    mk('skill.external.overlay', '外部技能覆盖层', '知识处理/技能/外部技能'),
    mk('skill.external.fork', '派生外部技能', '知识处理/技能/外部技能', { override: false, enabled: false }),
    mk('capture.tool-call', '采集：工具调用', '采集/工具采集/调用'),
    mk('capture.tool-result', '采集：工具结果', '采集/工具采集/结果'),
    mk('ui.shell', '界面外壳', '界面与星图/界面外壳'),
  ];
  const view = { enabled: true, view: 'controls', data: { generatedAt: 'x', enabled: 7, disabled: 1, switches } };
  const harness = uiHarness('controls', view, {}, 'zh');
  const host = harness.renderPage().find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  let tree = harness.renderChild(host);
  const group = (path) => tree.find((n) => n.props && n.props['data-engram-switch-group'] === path);
  const textOf = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node && node.children ? textOf(node.children) : '';
  const summaryText = (node) => textOf(node.children.find((c) => c && c.type === 'summary'));
  assert.equal(group('知识处理').type, 'details');
  assert.equal(group('知识处理').props.open, true);
  assert.equal(group('知识处理').props['aria-expanded'], 'true');
  assert.equal(group('知识处理').props['data-engram-switch-group-depth'], '1');
  assert.equal(summaryText(group('知识处理')), '知识处理5');
  assert.equal(summaryText(group('知识处理/记忆')), '记忆2');
  assert.equal(summaryText(group('知识处理/技能')), '技能3');
  assert.equal(summaryText(group('知识处理/技能/外部技能')), '外部技能2');
  assert.equal(group('知识处理/技能').props['data-engram-switch-group-depth'], '2');
  assert.equal(group('知识处理/技能/外部技能').props['data-engram-switch-group-depth'], '3');
  assert.equal(summaryText(group('采集')), '采集2');
  assert.equal(summaryText(group('采集/工具采集')), '工具采集2');
  assert.equal(summaryText(group('采集/工具采集/调用')), '调用1');
  assert.equal(summaryText(group('采集/工具采集/结果')), '结果1');
  assert.equal(summaryText(group('界面与星图')), '界面与星图1');
  const row = tree.find((n) => n.props && n.props['data-engram-switch'] === 'skill.external.overlay'); assert.ok(row);
  assert.equal(row.props.className, 'wb-control-row');
  assert.equal(row.props['data-engram-switch-state'], 'active');
  assert.ok(JSON.stringify(row).includes('外部技能覆盖层'), 'row title is the Chinese switch title');
  const toggle = walk(row).find((n) => n.props && n.props['data-engram-command'] === 'controls.setEnabled:skill.external.overlay'); assert.ok(toggle);
  assert.equal(toggle.props.role, 'switch');
  assert.equal(toggle.props['aria-label'], '切换开关 外部技能覆盖层', 'aria-label reuses the same title everywhere');
  const fork = tree.find((n) => n.props && n.props['data-engram-switch'] === 'skill.external.fork'); assert.ok(fork);
  assert.ok(walk(fork).some((n) => n.props && n.props['data-engram-command'] === 'controls.clearOverride:skill.external.fork'));
  group('知识处理/技能/外部技能').props.onToggle({ currentTarget: { open: false } });
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/技能/外部技能').props.open, false);
  assert.equal(group('知识处理/技能/外部技能').props['aria-expanded'], 'false');
  assert.equal(tree.some((n) => n.props && n.props['data-engram-switch'] === 'skill.external.overlay'), false, 'collapsed group hides its rows');
  assert.equal(summaryText(group('知识处理/技能/外部技能')), '外部技能2', 'a collapsed group still shows its count');
  group('知识处理/技能/外部技能').props.onToggle({ currentTarget: { open: true } });
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/技能/外部技能').props.open, true);
  assert.equal(group('知识处理/技能/外部技能').props['aria-expanded'], 'true');
  assert.ok(tree.some((n) => n.props && n.props['data-engram-switch'] === 'skill.external.overlay'));
  tree.find((n) => n.props && n.props['data-engram-controls-search'] !== undefined).props.onChange({ target: { value: '记忆包' } });
  tree = harness.renderChild(host);
  assert.ok(group('知识处理/记忆')); assert.ok(group('知识处理'));
  assert.equal(summaryText(group('知识处理')), '知识处理1');
  assert.equal(group('知识处理/技能'), undefined, 'empty groups disappear after searching');
  assert.equal(group('采集'), undefined);
  assert.equal(group('界面与星图'), undefined);
  assert.ok(tree.some((n) => n.props && n.props['data-engram-switch'] === 'memory.pack'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-switch'] === 'ui.shell'), false);
  tree.find((n) => n.props && n.props['data-engram-controls-search'] !== undefined).props.onChange({ target: { value: '' } });
  tree = harness.renderChild(host);
  assert.ok(group('采集'));
  tree.find((n) => n.props && n.props['data-engram-controls-filter'] === 'off').props.onClick();
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/记忆'), undefined, 'groups with no filtered switch disappear');
  assert.equal(group('采集'), undefined);
  assert.equal(group('界面与星图'), undefined);
  assert.equal(summaryText(group('知识处理')), '知识处理1');
  assert.equal(summaryText(group('知识处理/技能/外部技能')), '外部技能1');
  assert.ok(tree.some((n) => n.props && n.props['data-engram-switch'] === 'skill.external.fork'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-switch'] === 'skill.external.overlay'), false);
});

test('m8-P1 controls falls back to the localized other group for missing or malformed switch groups', () => {
  const switches = [
    { id: 'legacy.one', title: '旧开关', owner: 'legacy', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.legacy.one', backend: 'legacy.one.enabled' } },
    { id: 'legacy.two', title: '旧开关二', owner: 'legacy', group: 42, default: true, enabled: false, override: null, dependsOn: [], effect: { frontend: 'controls.legacy.two', backend: 'legacy.two.enabled' } },
    { id: 'legacy.three', title: '旧开关三', owner: 'legacy', group: ' / ', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.legacy.three', backend: 'legacy.three.enabled' } },
    { id: 'grouped.four', title: '记忆包', owner: 'memory-pack', group: '知识处理/记忆', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.grouped.four', backend: 'grouped.four.enabled' } },
  ];
  const view = { enabled: true, view: 'controls', data: { generatedAt: 'x', enabled: 3, disabled: 1, switches } };
  for (const [locale, label] of [['zh', '其他'], ['en', 'Other']]) {
    const harness = uiHarness('controls', view, {}, locale);
    const host = harness.renderPage().find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
    const tree = harness.renderChild(host);
    const other = tree.find((n) => n.props && n.props['data-engram-switch-group'] === label); assert.ok(other, locale + ' fallback group ' + label);
    assert.equal(other.type, 'details');
    assert.equal(other.props['data-engram-switch-group-depth'], '1');
    assert.equal(other.props['aria-expanded'], 'true');
    const summary = other.children.find((c) => c && c.type === 'summary'); assert.ok(summary);
    assert.equal(summary.children[0].children.join(''), label);
    assert.equal(summary.children[1].children.join(''), '3');
    const rowIds = tree.filter((n) => n.props && n.props['data-engram-switch']).map((n) => n.props['data-engram-switch']);
    for (const id of ['legacy.one', 'legacy.two', 'legacy.three', 'grouped.four']) assert.ok(rowIds.includes(id), locale + ' still renders ' + id);
    assert.ok(tree.some((n) => n.props && n.props['data-engram-switch-group'] === '知识处理/记忆'));
  }
});

test('m8-P1 controls force-expands a collapsed group for search hits and restores collapse after clearing', () => {
  const mk = (id, title, group, extra = {}) => ({ id, title, owner: 'owner', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.' + id, backend: id + '.enabled' }, group, ...extra });
  const switches = [
    mk('memory.pack', '记忆包', '知识处理/记忆'),
    mk('memory.capture', '记忆采集', '知识处理/记忆'),
    mk('skill.pack', '技能包', '知识处理/技能'),
    mk('ui.shell', '界面外壳', '界面与星图/界面外壳'),
  ];
  const view = { enabled: true, view: 'controls', data: { generatedAt: 'x', enabled: 4, disabled: 0, switches } };
  const harness = uiHarness('controls', view, {}, 'zh');
  const host = harness.renderPage().find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  let tree = harness.renderChild(host);
  const group = (path) => tree.find((n) => n.props && n.props['data-engram-switch-group'] === path);
  const rowVisible = (id) => tree.some((n) => n.props && n.props['data-engram-switch'] === id);
  group('知识处理/记忆').props.onToggle({ currentTarget: { open: false } });
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/记忆').props.open, false);
  assert.equal(group('知识处理/记忆').props['aria-expanded'], 'false');
  assert.equal(rowVisible('memory.pack'), false, 'collapsed group hides its rows before search');
  tree.find((n) => n.props && n.props['data-engram-controls-search'] !== undefined).props.onChange({ target: { value: '记忆包' } });
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/记忆').props.open, true, 'search forces a collapsed hit group open');
  assert.equal(group('知识处理/记忆').props['aria-expanded'], 'true');
  assert.equal(rowVisible('memory.pack'), true, 'the search hit row is visible');
  assert.equal(rowVisible('memory.capture'), false, 'non-matching rows stay filtered out');
  tree.find((n) => n.props && n.props['data-engram-controls-search'] !== undefined).props.onChange({ target: { value: '' } });
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/记忆').props.open, false, 'clearing search restores the user collapsed state');
  assert.equal(group('知识处理/记忆').props['aria-expanded'], 'false');
  assert.equal(rowVisible('memory.pack'), false, 'rows are hidden again after clearing search');
});

test('m8-P1 controls force-expands collapsed groups for filter hits and restores collapse after clearing the filter', () => {
  const mk = (id, title, group, extra = {}) => ({ id, title, owner: 'owner', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.' + id, backend: id + '.enabled' }, group, ...extra });
  const switches = [
    mk('memory.pack', '记忆包', '知识处理/记忆'),
    mk('skill.pack', '技能包', '知识处理/技能'),
    mk('skill.external.overlay', '外部技能覆盖层', '知识处理/技能/外部技能'),
    mk('skill.external.fork', '派生外部技能', '知识处理/技能/外部技能', { override: false, enabled: false }),
  ];
  const view = { enabled: true, view: 'controls', data: { generatedAt: 'x', enabled: 3, disabled: 1, switches } };
  const harness = uiHarness('controls', view, {}, 'zh');
  const host = harness.renderPage().find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  let tree = harness.renderChild(host);
  const group = (path) => tree.find((n) => n.props && n.props['data-engram-switch-group'] === path);
  const rowVisible = (id) => tree.some((n) => n.props && n.props['data-engram-switch'] === id);
  group('知识处理/技能/外部技能').props.onToggle({ currentTarget: { open: false } });
  tree = harness.renderChild(host);
  group('知识处理/技能').props.onToggle({ currentTarget: { open: false } });
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/技能').props.open, false);
  assert.equal(group('知识处理/技能/外部技能'), undefined, 'collapsed ancestors hide nested groups');
  assert.equal(rowVisible('skill.external.fork'), false);
  tree.find((n) => n.props && n.props['data-engram-controls-filter'] === 'off').props.onClick();
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/技能').props.open, true, 'filter forces the collapsed ancestor open');
  assert.equal(group('知识处理/技能').props['aria-expanded'], 'true');
  assert.equal(group('知识处理/技能/外部技能').props.open, true, 'filter forces the collapsed hit group open');
  assert.equal(group('知识处理/技能/外部技能').props['aria-expanded'], 'true');
  assert.equal(rowVisible('skill.external.fork'), true, 'the filter hit row is visible');
  assert.equal(rowVisible('skill.pack'), false, 'non-matching rows stay filtered out');
  assert.equal(rowVisible('memory.pack'), false);
  assert.equal(group('知识处理/记忆'), undefined, 'empty groups disappear under the filter');
  tree.find((n) => n.props && n.props['data-engram-controls-filter'] === 'all').props.onClick();
  tree = harness.renderChild(host);
  assert.equal(group('知识处理/技能').props.open, false, 'clearing the filter restores the user collapsed state');
  assert.equal(group('知识处理/技能').props['aria-expanded'], 'false');
  assert.equal(group('知识处理/技能/外部技能'), undefined, 'the nested group stays hidden after clearing the filter');
  assert.equal(rowVisible('skill.external.fork'), false);
  assert.ok(group('知识处理/记忆'));
});
