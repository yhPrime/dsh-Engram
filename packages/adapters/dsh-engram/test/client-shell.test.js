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
function fakeCtx() {
  const regs = []; const ctx = { slots: { inject(owner, cb) { regs.push({ owner, value: cb() }); }, register(opts, component) { return { opts, component }; } } };
  return { ctx, regs };
}
function walk(node) { if (Array.isArray(node)) return node.flatMap(walk); if (!node || typeof node !== 'object') return []; return [node, ...walk(node.children ?? [])]; }

test('client factory registers sidebar entry and same-id main panel through slots', () => {
  const react = { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(v) { return [v, () => {}]; } };
  const { definition, plugin } = loadModule(react); assert.equal(definition.id, 'dsh-engram'); assert.deepEqual([...plugin.inject], ['slots']); const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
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
