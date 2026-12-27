import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { viewApiPlugin } from '../../../system/view-api/src/index.js';
import { uiShellPlugin, UiShellError } from '../src/index.js';
import { escapeHtml, renderKnowledgeTree, renderInbox, renderSkillManager, renderRuntimeTrace, renderControls, renderStarMapPanel, renderWorkbench } from '../src/panels.js';
import { normalizeLocalRequest, renderLocalPage } from '../src/local-app.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7d-panel-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(viewApiPlugin).whenReady();
  await kernel.plugin(uiShellPlugin).whenReady();
  return { kernel, root, switches: kernel.ctx.get('featureSwitches'), memory: kernel.ctx.get('memoryPack'), ui: kernel.ctx.get('uiShell') };
}
const X = '<img src=x onerror=alert(1)> & "quote" \'single\'';

test('escapeHtml escapes all five HTML metacharacters', () => {
  assert.equal(escapeHtml(X), '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quote&quot; &#39;single&#39;');
  assert.equal(escapeHtml(null), ''); assert.equal(escapeHtml(undefined), '');
});

test('knowledge-tree and inbox HTML are semantic, escaped, actionable and have empty states', () => {
  const tree = { themes: [{ themeId: 't" onclick="x', label: X, count: 1, children: [{ typeId: 'memory.fact', label: 'memory', shape: 'octahedron', count: 1, nodes: [{ id: 'n<1>', title: X, state: 'candidate', revision: 2 }] }] }] };
  const kt = renderKnowledgeTree(tree);
  assert.match(kt, /data-workbench="knowledge-tree"/); assert.match(kt, /<details/); assert.ok(!kt.includes('<img')) ; assert.ok(kt.includes('&lt;img'));
  assert.ok(kt.includes('data-node-id="n&lt;1&gt;"')); assert.ok(kt.includes('data-theme-id="t&quot; onclick=&quot;x"'));
  assert.match(renderKnowledgeTree({ themes: [] }), /data-empty="true"/);
  const inbox = { total: 2, items: [
    { id: 'm1', typeId: 'memory.fact', state: 'candidate', revision: 1, title: 'M '+X, excerpt: X, actions: ['promote','reject','retire'] },
    { id: 'e1', typeId: 'experience.lesson', state: 'verified', revision: 4, title: 'E', excerpt: 'ex', actions: ['activate','retire'] },
  ] };
  const ih = renderInbox(inbox);
  assert.ok(!ih.includes('<img')); assert.ok(ih.includes('data-command="memory.promote"'));
  assert.ok(ih.includes('data-command="memory.reject"')); assert.ok(ih.includes('data-command="experience.activate"'));
  assert.ok(ih.includes('data-requires-reviewer="true"') && ih.includes('data-requires-reviewer="false"'));
  assert.ok(ih.includes('data-reviewer-input="true"')); assert.ok(ih.includes('data-node-id="m1"'));
  assert.ok(ih.indexOf('data-command="experience.activate"') > ih.indexOf('data-command="memory.promote"'));
  assert.match(renderInbox({ total: 0, items: [] }), /data-empty="true"/);
  assert.ok(renderInbox({ total: 1, items: [{ id:'x', typeId:'memory.fact', state:'candidate', title:'x', actions: [] }] }).includes('No actions available.'));
});

test('skill-manager does not show body and renders actions with reviewer requirement only for activate', () => {
  const dto = { total: 1, items: [{ id: 's1', name: 'S '+X, description: X, state: 'active', revision: 9, tags: [X], revHash: 'abc', body: 'SECRET BODY', files: [{ path: 'a' }], actions: ['deprecate', 'retire', 'revise'] }, { id:'d1', name:'Draft', description:'', state:'draft', revision:1, tags:[], files:[], actions:['activate','retire'] }] };
  const html = renderSkillManager(dto);
  assert.ok(html.includes('data-command="skill.deprecate"') && html.includes('data-command="skill.revise"'));
  assert.ok(html.includes('data-needs-form="true"')); assert.ok(!html.includes('SECRET BODY')); assert.ok(!html.includes('<img'));
  assert.ok(html.includes('data-command="skill.activate"')); assert.ok(html.includes('data-requires-reviewer="true"'));
  assert.ok(html.indexOf('data-reviewer-input="true"') > html.indexOf('data-node-id="d1"'));
  assert.match(renderSkillManager({ total: 0, items: [] }), /data-empty="true"/);
  // M7.2b2 optional read-only aging hints: legacy fixtures above stay byte-compatible; when present they render as escaped hints only.
  const legacy = renderSkillManager(dto);
  assert.equal(legacy.includes('data-skill-age-days'), false); assert.equal(legacy.includes('data-skill-stale-advice'), false);
  const aged = renderSkillManager({ total: 2, items: [
    { id: 'a30', name: 'Aged draft', description: 'old', state: 'draft', revision: 2, tags: [], files: [{ path: 'SKILL.md', size: 1 }], updatedAt: '2026-11-01T00:00:00.000Z', actions: ['activate', 'retire'], ageDays: 30, staleAdvice: { action: 'retire', reason: 'draft-stale', thresholdDays: 30, ageDays: 30 } },
    { id: 'a0', name: 'Fresh active', description: 'new', state: 'active', revision: 3, tags: [], files: [], actions: ['retire'], ageDays: null, staleAdvice: null },
  ] });
  assert.ok(aged.includes('data-skill-age-days="30"')); assert.ok(aged.includes('Draft age 30 days'));
  assert.ok(aged.includes('data-skill-stale-advice="draft-stale"')); assert.ok(aged.includes('data-skill-stale-threshold="30"')); assert.ok(aged.includes('data-skill-stale-days="30"')); assert.ok(aged.includes('Retire suggested (advice only)'));
  assert.equal(aged.split('data-skill-stale-advice=').length - 1, 1, 'no stale advice for the active item');
  assert.equal(aged.split('data-skill-age-days=').length - 1, 1, 'no age for the active item');
  assert.ok(aged.includes('data-command="skill.retire"'), 'existing explicit actions are preserved'); assert.equal(/data-skill-stale-advice[^>]*data-command/.test(aged), false, 'advice is never a command');
});

test('runtime-trace tables escape values, omit payload, and controls reflects checked/enabled/override state', () => {
  const html = renderRuntimeTrace({ runs: [{ id: X, kind: 'sleep', status: 'failed', startedAt: 'now', payloadSecret: 'NOPE' }], outbox: [{ id: 3, eventType: 'node.updated', subjectId: X, revision: 2, processedAt: null, payload: { secret: 'PAYLOAD-NOT-SHOWN' } }] });
  assert.ok(html.includes('data-table="runs"') && html.includes('data-table="outbox"')); assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('PAYLOAD-NOT-SHOWN')); assert.ok(html.includes('pending'));
  assert.match(renderRuntimeTrace({ runs: [], outbox: [] }), /data-empty="true" data-empty-of="runs"/);
  const controls = renderControls({ enabled: 1, disabled: 1, switches: [
    { id: 'memory.pack', title: 'Memory', owner: 'memory', default: true, enabled: true, override: null, dependsOn: [] },
    { id: 'ui.inbox', title: 'Inbox '+X, owner: 'ui-shell', default: true, enabled: false, override: false, dependsOn: ['ui.shell'] },
  ] });
  assert.match(controls, /data-switch-id="memory.pack"[^>]*checked/); assert.ok(controls.includes('data-enabled="false"'));
  assert.ok(!controls.includes('<img')); assert.ok(controls.includes('data-command="controls.setEnabled"'));
  assert.ok(controls.includes('override off') && controls.includes('disabled'));
  assert.match(renderControls({ enabled:0, disabled:0, switches: [] }), /data-empty="true"/);
});

test('star-map canvas shell and dispatch are safe and keys map to the right views', () => {
  const sm = { themes: [{ id: 'theme:x', label: X, count: 2 }], nodes: [{ id: 'n1' }, { id: 'n2' }], edges: [{ id: 'e1' }] };
  const html = renderStarMapPanel(sm, { layout: 'layers', width: 800, height: 600 });
  assert.ok(html.includes('data-engram-star-map="true"')); assert.ok(html.includes('data-layout="layers"')); assert.ok(html.includes('width="800"'));
  assert.ok(html.includes('tabindex="0"') && html.includes('role="img"')); assert.ok(!html.includes('<img')); assert.ok(html.includes('aria-label="Knowledge star map with 2 nodes in 1 themes'));
  assert.equal(renderWorkbench('star-map', sm), renderStarMapPanel(sm, {})); assert.equal(renderWorkbench('controls', { switches: [] }).includes('data-workbench="controls"'), true);
  for (const name of ['home','knowledge-tree','inbox','skill-manager','runtime-trace','controls']) assert.equal(renderWorkbench(name, name === 'home' ? {} : name === 'knowledge-tree' ? {themes:[]} : name === 'inbox' ? {items:[], total:0} : name === 'skill-manager' ? {items:[], total:0} : name === 'runtime-trace' ? {runs:[], outbox:[]} : {switches:[]}).includes('data-workbench="' + name + '"'), true);
  assert.throws(() => renderWorkbench('nope', {}), (e) => e instanceof UiShellError && e.code === 'UI_UNKNOWN_VIEW');
});

test('normalizeLocalRequest parses view and defaults; local page is a complete document with nav, CSS and correct states', async (t) => {
  assert.deepEqual({ ...normalizeLocalRequest(''), ...normalizeLocalRequest() }, { view: 'star-map', view: 'star-map' });
  assert.equal(normalizeLocalRequest('?view=inbox').view, 'inbox'); assert.equal(normalizeLocalRequest('?view=%E4%B8%AD').view, '中'); assert.equal(normalizeLocalRequest('?view=%20').view, 'star-map');
  assert.throws(() => normalizeLocalRequest(42), (e) => e.code === 'UI_INVALID');
  const b = await boot(t); b.memory.capture({ text: 'local memory '+X, title: 'Local '+X });
  const page = renderLocalPage({ uiShell: b.ui, active: 'inbox' });
  assert.match(page, /^<!doctype html>/); assert.match(page, /<html lang="zh-CN" data-engram-local-app="true">/); assert.match(page, /<title>Engram · /); assert.ok(page.includes('<style>'));
  assert.ok(page.includes('data-view="inbox"')); assert.ok(page.includes('data-view-state="enabled"')); assert.ok(page.includes('data-workbench="inbox"'));
  assert.ok(page.includes('?view=star-map') && page.includes('aria-current="page"')); assert.ok(page.includes('data-command="memory.promote"'));
  assert.ok(!page.includes('<img')); assert.ok(!page.includes('<script')); assert.ok(page.includes('Local UI preview'));
  b.switches.setEnabled('ui.inbox', false); const disabled = renderLocalPage({ uiShell: b.ui, active: 'inbox' });
  assert.ok(disabled.includes('data-view-state="disabled"')); assert.ok(!disabled.includes('data-workbench="inbox"')); assert.ok(disabled.includes('data-disabled-view="inbox"'));
  b.switches.setEnabled('ui.shell', false); const off = renderLocalPage({ uiShell: b.ui, active: 'star-map' });
  assert.ok(off.includes('data-view-state="shell-disabled"')); assert.ok(!off.includes('data-engram-star-map'));
  b.switches.setEnabled('ui.shell', true);
  const unknown = renderLocalPage({ uiShell: b.ui, active: 'not-a-view' }); assert.ok(unknown.includes('data-view-state="unknown"')); assert.ok(unknown.includes('Unknown workbench: not-a-view'));
  assert.throws(() => renderLocalPage({}), (e) => e instanceof UiShellError && e.code === 'UI_INVALID');
});

test('M7 rule review inbox maps rule.directive to rule.activate/rule.retire and shows the reviewer input only for activation', () => {
  const html = renderInbox({ total: 1, items: [{ id: 'rule-1', typeId: 'rule.directive', state: 'draft', revision: 1, title: '回答格式', excerpt: '用户明确要求：先给结论。', actions: ['activate', 'retire'] }] });
  assert.ok(html.includes('data-type-id="rule.directive"'));
  const activate = html.match(/<button[^>]*data-command="rule\.activate"[^>]*>/u);
  const retire = html.match(/<button[^>]*data-command="rule\.retire"[^>]*>/u);
  assert.ok(activate && retire);
  assert.ok(activate[0].includes('data-requires-reviewer="true"'));
  assert.ok(retire[0].includes('data-requires-reviewer="false"'));
  assert.ok(html.includes('>Retire</button>'));
  assert.equal(html.includes('data-reviewer-input="true"'), true);
  assert.equal(html.includes('memory.'), false);
  // A rule retirement is not reviewer-gated by the panel when the DTO does not offer activation.
  const retireOnly = renderInbox({ total: 1, items: [{ id: 'rule-2', typeId: 'rule.directive', state: 'draft', revision: 1, title: 'Retire only', actions: ['retire'] }] });
  assert.ok(retireOnly.includes('data-command="rule.retire"'));
  assert.equal(retireOnly.includes('data-reviewer-input="true"'), false);
});
