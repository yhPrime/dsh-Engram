// plan: K7d adversarial tests for the pure HTML workbench panels and the local UI document.
// Read-only against src: no source edits. Covers escapeHtml in text/attribute contexts for every
// rendered DTO field, inbox action/reviewer pairing against the reachable View API action matrix,
// skill-manager body/revise isolation, runtime payload non-disclosure, controls checked/override
// state, star-map canvas shell/legend/colour safety, renderWorkbench dispatch/error identity,
// normalizeLocalRequest parsing/encoding/error edges, every local page state, uiShell call surface,
// getter snapshot semantics and an end-to-end live-kernel XSS probe.
// [REGRESSION] marks the two confirmed K7d gaps (found on fb3788f) that are fixed in the current working tree.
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
import { UiShell, UiShellError, uiShellPlugin } from '../src/index.js';
import {
  escapeHtml, renderKnowledgeTree, renderInbox, renderSkillManager, renderRuntimeTrace,
  renderControls, renderStarMapPanel, renderWorkbench,
} from '../src/panels.js';
import { themeColor } from '../src/star-map.js';
import { normalizeLocalRequest, renderLocalPage } from '../src/local-app.js';

const ATTACK = '\'"' + '><svg onload=alert(1)></svg><img src=x onerror=alert(2)> & "q" \'s\' </title><script>alert(3)</script>';
const ATTACK_ESC = escapeHtml(ATTACK);
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const FORBIDDEN_TAGS = new Set(['script', 'link', 'iframe', 'object', 'embed', 'form', 'img', 'svg']);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// Minimal tokenizer for the HTML this package emits: quotes inside attributes are always escaped,
// so any raw '>' in a tag would be a real attribute break. Returns parsed tags + attributes.
function walkMarkup(html) {
  let source = html.replace(/^<!doctype html>\r?\n/, '');
  source = source.replace(/<style>[\s\S]*?<\/style>/g, '<style></style>');
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  const tokens = [];
  let match;
  while ((match = tagRe.exec(source)) !== null) {
    const raw = match[0];
    const name = match[1].toLowerCase();
    const rest = match[2];
    const closing = raw.startsWith('</');
    const attrs = [];
    if (!closing) {
      let attrText = rest;
      if (attrText.endsWith('/')) attrText = attrText.slice(0, -1);
      if (attrText.trim() !== '') {
        const attrRe = /([^\s=]+)(?:="([^"]*)")?/g;
        let attr;
        while ((attr = attrRe.exec(attrText)) !== null) {
          if (attr[2] === undefined) assert.equal(attr[1], 'checked', 'only checked may be a boolean attribute: ' + raw.slice(0, 120));
          attrs.push([attr[1], attr[2] === undefined ? null : attr[2]]);
        }
        const rebuilt = attrs.map(([k, v]) => v === null ? k : k + '="' + v + '"').join(' ');
        assert.equal(rebuilt, attrText.trim(), 'attribute grammar must be fully consumed: ' + raw.slice(0, 120));
      }
    }
    tokens.push({ raw, name, closing, attrs });
  }
  const residual = source.replace(tagRe, '');
  assert.equal(residual.includes('<'), false, 'raw < leaked outside tags: ' + residual.slice(0, 200));
  const stack = [];
  for (const token of tokens) {
    if (token.closing) {
      const top = stack.pop();
      assert.equal(top, token.name, 'mismatched closing tag ' + token.name + ' expected ' + top);
    } else if (!VOID_TAGS.has(token.name)) {
      stack.push(token.name);
    }
  }
  assert.deepEqual(stack, [], 'unclosed tags: ' + stack.join(','));
  return tokens;
}

function attrsOf(token) {
  return Object.fromEntries(token.attrs);
}
function tags(tokens, name) {
  return tokens.filter((token) => token.name === name && !token.closing).map(attrsOf);
}

function assertSafeMarkup(html, label) {
  const tokens = walkMarkup(html);
  for (const token of tokens) {
    assert.equal(FORBIDDEN_TAGS.has(token.name), false, label + ': forbidden tag <' + token.name + '>');
    for (const [name, value] of token.attrs) {
      assert.equal(/^on/i.test(name), false, label + ': event handler attribute ' + name);
      assert.notEqual(name, 'src', label + ': src attribute must never be emitted');
      if (name === 'href') assert.match(value, /^\?view=[^\s"'<>]*$/, label + ': only local view links are allowed');
      if (name === 'style') assert.match(value, /^background-color:hsl\([0-9]{1,3}, [0-9]{1,2}%, [0-9]{1,2}%\)$/, label + ': only computed theme colours go into style');
    }
    if (token.name === 'button' && !token.closing) {
      const map = attrsOf(token);
      assert.equal(map.type, 'button', label + ': every button is type=button');
    }
    if (token.name === 'input' && !token.closing) {
      const map = attrsOf(token);
      assert.ok(['text', 'checkbox'].includes(map.type), label + ': input type is text or checkbox');
    }
  }
  return tokens;
}

function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7d-adv-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return (async () => {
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
    return {
      kernel, root,
      switches: kernel.ctx.get('featureSwitches'), memory: kernel.ctx.get('memoryPack'),
      ui: kernel.ctx.get('uiShell'), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'),
    };
  })();
}

test('escapeHtml escapes exactly the five HTML metacharacters once, preserves non-strings and never passes raw markup', () => {
  assert.equal(escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml(false), 'false');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml('&amp;'), '&amp;amp;', 'already-escaped text is re-escaped, never decoded');
  assert.equal(escapeHtml({ toString() { return ATTACK; } }), ATTACK_ESC);
  assert.equal(ATTACK_ESC.includes('<'), false);
  assert.equal(ATTACK_ESC.includes('>'), false);
  assert.equal(ATTACK_ESC.includes('"'), false);
  assert.equal(ATTACK_ESC.includes('\''), false);
});

test('knowledge-tree escapes every DTO string in text and attribute contexts; counts, state, revision fallbacks and empty state stay intact', () => {
  const dto = deepFreeze({
    themes: [{
      themeId: ATTACK, label: ATTACK, count: ATTACK,
      children: [{ typeId: ATTACK, label: ATTACK, count: ATTACK, nodes: [{ id: ATTACK, title: ATTACK, state: ATTACK, revision: ATTACK }] }],
    }],
  });
  const html = renderKnowledgeTree(dto);
  const tokens = assertSafeMarkup(html, 'knowledge-tree attack');
  for (const attr of ['data-theme-id', 'data-type-id', 'data-node-id', 'data-state']) {
    assert.ok(html.includes(attr + '="' + ATTACK_ESC + '"'), attr + ' carries the fully escaped value');
  }
  assert.ok(html.includes('data-workbench="knowledge-tree"'));
  assert.ok(html.includes('aria-labelledby="engram-knowledge-tree-title"'));
  assert.ok(html.includes('<h2 id="engram-knowledge-tree-title">Knowledge tree</h2>'));
  assert.ok(html.includes('data-theme-count="1"'));
  assert.ok(html.includes('>1 theme</p>'));
  assert.ok(html.includes('<details class="engram-theme"'));
  assert.ok(html.includes('<summary>' + ATTACK_ESC + ' <span class="engram-count">' + ATTACK_ESC + '</span></summary>'));
  assert.ok(html.includes('<h3>' + ATTACK_ESC + ' <span class="engram-count">' + ATTACK_ESC + '</span></h3>'));
  assert.ok(html.includes('<span class="engram-title">' + ATTACK_ESC + '</span>'));
  assert.ok(html.includes('rev ' + ATTACK_ESC + '</span>'));
  assert.ok(html.includes('data-state="' + ATTACK_ESC + '">' + ATTACK_ESC + '</span>'));
  assert.equal(html.includes(ATTACK), false, 'raw payload never survives');
  assert.equal(tags(tokens, 'details').length, 1);
  assert.equal(tags(tokens, 'section').length >= 1, true);

  const plain = renderKnowledgeTree({
    themes: [
      { themeId: 'theme-a', theme: 'Theme A', count: 2, children: [{ typeId: 'memory.fact', count: 2, nodes: [{ id: 'n1', title: 'N1', state: 'active', revision: 3 }] }] },
      { themeId: 'theme-b', count: 1, children: [{ typeId: 'x', label: 'X', count: 1, nodes: [{ id: 'n2', title: 'N2', state: 'candidate' }] }] },
    ],
  });
  assert.ok(plain.includes('2 themes'));
  assert.ok(plain.includes('Theme A'), 'label falls back to theme');
  assert.ok(plain.includes('Uncategorized'), 'missing label and theme fall back to Uncategorized');
  assert.ok(plain.includes('rev 3'));
  assert.ok(plain.includes('rev </span>'), 'missing revision renders empty');
  assert.ok(plain.includes('<h3>memory.fact '), 'missing type label falls back to typeId');
  assert.ok(plain.includes('memory.fact'));
  assert.ok(plain.includes('N2'));

  for (const empty of [renderKnowledgeTree({ themes: [] }), renderKnowledgeTree(), renderKnowledgeTree({})]) {
    assert.ok(empty.includes('data-empty="true"'));
    assert.ok(empty.includes('No knowledge yet.'));
    assert.ok(empty.includes('data-theme-count="0"'));
    assert.ok(empty.includes('0 themes'));
    assertSafeMarkup(empty, 'knowledge-tree empty');
  }
});

test('inbox: reachable view DTO actions map to the exact commands, reviewer input only for memory.promote/reject + skill.activate, all fields escaped', () => {
  const rows = [
    { typeId: 'memory.fact', state: 'candidate', actions: ['promote', 'reject', 'retire'], labels: ['Promote', 'Reject', 'Retire'], reviewer: ['memory.promote', 'memory.reject'] },
    { typeId: 'experience.lesson', state: 'candidate', actions: ['verify', 'retire'], labels: ['Verify', 'Retire'], reviewer: [] },
    { typeId: 'experience.lesson', state: 'verified', actions: ['activate', 'retire'], labels: ['Activate', 'Retire'], reviewer: [] },
    { typeId: 'skill.entry', state: 'draft', actions: ['activate', 'retire'], labels: ['Activate', 'Retire'], reviewer: ['skill.activate'] },
  ];
  for (const row of rows) {
    const html = renderInbox({ total: 1, items: [{ id: 'node-1', typeId: row.typeId, state: row.state, revision: 7, title: 'T', excerpt: 'E', theme: 'th', actions: row.actions }] });
    const tokens = assertSafeMarkup(html, 'inbox ' + row.typeId + '|' + row.state);
    const buttons = tags(tokens, 'button');
    const commands = row.actions.map((action) => ({ 'memory.fact': 'memory.', 'experience.lesson': 'experience.', 'skill.entry': 'skill.' }[row.typeId] + action));
    assert.deepEqual(buttons.map((b) => b['data-command']), commands);
    assert.deepEqual(buttons.map((b) => b['data-node-id']), commands.map(() => 'node-1'));
    assert.deepEqual(buttons.map((b) => b['data-revision']), commands.map(() => '7'));
    assert.deepEqual(buttons.map((b) => b['data-requires-reviewer']), commands.map((c) => row.reviewer.includes(c) ? 'true' : 'false'));
    assert.deepEqual([...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]), row.labels);
    const reviewerInputs = tags(tokens, 'input').filter((i) => i['data-reviewer-input'] === 'true');
    assert.equal(reviewerInputs.length, row.reviewer.length ? 1 : 0, 'one reviewer input per card that needs one');
    if (row.reviewer.length) {
      assert.equal(reviewerInputs[0].type, 'text');
      assert.equal(reviewerInputs[0].name, 'reviewer');
      assert.equal(reviewerInputs[0]['aria-label'], 'Reviewer for node-1');
      assert.ok(html.includes('class="engram-reviewer"'));
    }
    assert.equal(html.includes('data-requires-reviewer="true"'), row.reviewer.length > 0);
    assert.ok(html.includes('data-workbench="inbox"'));
    assert.ok(html.includes('data-workbench-item="inbox"'));
    assert.ok(html.includes('data-state="' + row.state + '"'));
    assert.ok(html.includes('1 pending'));
  }

  // every DTO text field and attribute is escaped (typeId kept known so the command pair exists)
  const nasty = {
    total: ATTACK,
    items: [{ id: ATTACK, typeId: 'memory.fact', state: ATTACK, revision: ATTACK, title: ATTACK, theme: ATTACK, excerpt: ATTACK, actions: ['promote'] }],
  };
  const html = renderInbox(deepFreeze(nasty));
  assertSafeMarkup(html, 'inbox attack');
  assert.ok(html.includes('data-total="' + ATTACK_ESC + '"'));
  assert.ok(html.includes('>' + ATTACK_ESC + ' pending</p>'));
  assert.ok(html.includes('data-workbench-item="inbox" data-node-id="' + ATTACK_ESC + '" data-type-id="memory.fact" data-state="' + ATTACK_ESC + '"'));
  assert.ok(html.includes('data-command="memory.promote" data-node-id="' + ATTACK_ESC + '" data-revision="' + ATTACK_ESC + '"'));
  assert.ok(html.includes('aria-label="Reviewer for ' + ATTACK_ESC + '"'));
  assert.ok(html.includes('<h3>' + ATTACK_ESC + '</h3>'));
  assert.ok(html.includes('<p class="engram-theme-name">' + ATTACK_ESC + '</p>'));
  assert.ok(html.includes('<p class="engram-excerpt">' + ATTACK_ESC + '</p>'));
  assert.ok(html.includes('rev ' + ATTACK_ESC + '</span>'));
  assert.equal(html.includes(ATTACK), false);

  // an unknown type cannot form a command: no buttons, escaped data-type-id, "No actions available."
  const unknownType = renderInbox({ total: 1, items: [{ id: 'x', typeId: ATTACK, state: 'candidate', revision: 1, title: 't', actions: ['promote', 'reject'] }] });
  assertSafeMarkup(unknownType, 'inbox unknown type');
  assert.equal(tags(walkMarkup(unknownType), 'button').length, 0);
  assert.ok(unknownType.includes('data-type-id="' + ATTACK_ESC + '"'));
  assert.ok(unknownType.includes('<p class="engram-no-actions">No actions available.</p>'));
  assert.equal(unknownType.includes('data-reviewer-input'), false);

  // empty actions list is explained, totals fall back to items.length
  const noActions = renderInbox({ items: [{ id: 'n', typeId: 'memory.fact', state: 'candidate', revision: 1, title: 't', actions: [] }] });
  assert.ok(noActions.includes('data-total="1"'));
  assert.ok(noActions.includes('No actions available.'));
  assert.equal(noActions.includes('<button'), false);
  assert.equal(noActions.includes('data-reviewer-input'), false);
  for (const empty of [renderInbox({ total: 0, items: [] }), renderInbox(), renderInbox({})]) {
    assert.ok(empty.includes('data-empty="true"'));
    assert.ok(empty.includes('Nothing to review.'));
    assert.ok(empty.includes('data-workbench="inbox"'));
  }
});

test('[REGRESSION] inbox drops actions outside the type/verb whitelist instead of rendering an unknown memory.* command button (was [DEFECT] on fb3788f)', () => {
  // README K7d: "Unknown/empty actions are omitted with an explanation." On fb3788f panels.js:44 only
  // checked that the prefix command was truthy, so any verb on a known type became a button.
  const html = renderInbox({ total: 1, items: [{ id: 'm1', typeId: 'memory.fact', state: 'candidate', revision: 1, title: 't', excerpt: 'e', actions: ['promote', 'explode'] }] });
  assert.ok(html.includes('data-command="memory.promote"'), 'the known action still renders');
  assert.equal(html.includes('data-command="memory.explode"'), false, 'unknown action must not become a command');
  assert.equal(html.includes('>explode</button>'), false, 'unknown action must not become a button label');
  assert.ok(html.includes('No actions available.') || html.includes('data-command="memory.promote"'));
});

test('skill-manager: every field escaped, action/reviewer/form flags only on the right buttons, body and revise content never leak', () => {
  const secret = 'TOP-SECRET-BODY-9f3a';
  const dto = deepFreeze({
    total: 1,
    items: [{
      id: ATTACK, name: ATTACK, description: ATTACK, state: ATTACK, revision: ATTACK,
      tags: [ATTACK, 'plain-tag'], revHash: ATTACK, files: [{ path: 'a' }, { path: 'b' }], body: secret,
      actions: ['deprecate', 'retire', 'revise'],
    }],
  });
  const html = renderSkillManager(dto);
  const tokens = assertSafeMarkup(html, 'skill-manager attack');
  const buttons = tags(tokens, 'button');
  assert.deepEqual(buttons.map((b) => b['data-command']), ['skill.deprecate', 'skill.retire', 'skill.revise']);
  assert.deepEqual(buttons.map((b) => b['data-requires-reviewer']), ['false', 'false', 'false']);
  assert.deepEqual(buttons.map((b) => b['data-node-id']), [ATTACK_ESC, ATTACK_ESC, ATTACK_ESC]);
  assert.deepEqual(buttons.map((b) => b['data-revision']), [ATTACK_ESC, ATTACK_ESC, ATTACK_ESC]);
  assert.equal(buttons[0]['data-needs-form'], undefined);
  assert.equal(buttons[1]['data-needs-form'], undefined);
  assert.equal(buttons[2]['data-needs-form'], 'true');
  assert.equal(tags(tokens, 'input').length, 0, 'no reviewer input when skill.activate is absent');
  assert.equal(html.includes('data-reviewer-input'), false);
  assert.ok(html.includes('Revise opens an editor form for name, description, body and tags.'));
  assert.equal(html.includes(secret), false, 'skill body is never rendered');
  assert.equal(html.includes('SECRET'), false);
  assert.equal(html.includes(ATTACK), false);
  assert.ok(html.includes('data-node-id="' + ATTACK_ESC + '" data-state="' + ATTACK_ESC + '"'));
  assert.ok(html.includes('<h3>' + ATTACK_ESC + '</h3>'));
  assert.ok(html.includes('<p class="engram-description">' + ATTACK_ESC + '</p>'));
  assert.ok(html.includes('<li>' + ATTACK_ESC + '</li>'));
  assert.ok(html.includes('<li>plain-tag</li>'));
  assert.ok(html.includes('revHash ' + ATTACK_ESC + '</p>'));
  assert.ok(html.includes('rev ' + ATTACK_ESC + '</span>'));
  assert.ok(html.includes('2 files'));
  assert.ok(html.includes('aria-label="Tags"'));
  assert.ok(html.includes('data-workbench="skill-manager"'));

  // activate -> one reviewer input on that card only; revise absent -> no needs-form; body still hidden
  const activeDto = {
    total: 2,
    items: [
      { id: 'draft-1', name: null, description: '', state: 'draft', revision: 2, tags: [], files: [], body: secret, actions: ['activate', 'retire'] },
      { id: 'live-1', name: 'Live', description: '', state: 'active', revision: 3, tags: [], files: [], body: secret, actions: ['deprecate', 'revise'] },
    ],
  };
  const activeHtml = renderSkillManager(activeDto);
  const activeTokens = assertSafeMarkup(activeHtml, 'skill-manager active');
  const activeButtons = tags(activeTokens, 'button');
  assert.deepEqual(activeButtons.map((b) => b['data-command']), ['skill.activate', 'skill.retire', 'skill.deprecate', 'skill.revise']);
  assert.deepEqual(activeButtons.map((b) => b['data-requires-reviewer']), ['true', 'false', 'false', 'false']);
  assert.equal(activeButtons[0]['data-needs-form'], undefined);
  assert.equal(activeButtons[3]['data-needs-form'], 'true');
  assert.equal(activeButtons.filter((b) => b['data-requires-reviewer'] === 'true').length, 1);
  const reviewerInputs = tags(activeTokens, 'input').filter((i) => i['data-reviewer-input'] === 'true');
  assert.equal(reviewerInputs.length, 1);
  assert.equal(reviewerInputs[0]['aria-label'], 'Reviewer for draft-1');
  assert.ok(activeHtml.includes('<h3>draft-1</h3>'), 'null name falls back to id');
  assert.equal(activeHtml.includes(secret), false);
  assert.ok(activeHtml.includes('2 skills'));
  assert.equal(tags(activeTokens, 'input').length, 1);

  for (const empty of [renderSkillManager({ total: 0, items: [] }), renderSkillManager(), renderSkillManager({})]) {
    assert.ok(empty.includes('data-empty="true"'));
    assert.ok(empty.includes('No skills yet.'));
    assert.ok(empty.includes('0 skills'));
  }
  const single = renderSkillManager({ total: 1, items: [{ id: 's', name: 'S', state: 'active', revision: 1, tags: [], files: [], actions: [] }] });
  assert.ok(single.includes('1 skill<'));
  assert.ok(single.includes('0 files'));
  assert.equal(single.includes('1 file'), false);
  const oneFile = renderSkillManager({ total: 1, items: [{ id: 's', name: 'S', state: 'active', revision: 1, tags: [], files: [{ path: 'a' }], actions: [] }] });
  assert.ok(oneFile.includes('1 file<'));
  assert.equal(oneFile.includes('1 files'), false);
  assert.equal(single.includes('<button'), false);
  assert.ok(single.includes('data-workbench="skill-manager"'));
});

test('runtime-trace renders only whitelisted run/outbox fields, escapes them and never expands payloads', () => {
  let payloadReads = 0;
  const dto = {
    runs: [{ id: ATTACK, kind: ATTACK, status: ATTACK, startedAt: ATTACK, payload: undefined }],
    outbox: [
      { id: ATTACK, eventType: ATTACK, subjectId: ATTACK, revision: ATTACK, processedAt: null, payload: { secret: 'OUTBOX-PAYLOAD-SECRET-77' } },
      { id: 'o2', eventType: 'node.updated', subjectId: 's2', revision: 0, processedAt: ATTACK, payload: { secret: 'OUTBOX-PAYLOAD-SECRET-77' } },
    ],
  };
  Object.defineProperty(dto.runs[0], 'payload', { enumerable: true, get() { payloadReads += 1; throw new Error('payload getter was read'); } });
  const html = renderRuntimeTrace(dto);
  const tokens = assertSafeMarkup(html, 'runtime-trace attack');
  assert.equal(payloadReads, 0, 'run payload is never read/expanded');
  assert.equal(html.includes('OUTBOX-PAYLOAD-SECRET-77'), false);
  assert.equal(html.includes('secret'), false);
  const runs = tags(tokens, 'tr').filter((row) => 'data-run-id' in row);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]['data-run-id'], ATTACK_ESC);
  assert.equal(runs[0]['data-status'], ATTACK_ESC);
  const outbox = tags(tokens, 'tr').filter((row) => 'data-outbox-id' in row);
  assert.equal(outbox.length, 2);
  assert.equal(outbox[0]['data-outbox-id'], ATTACK_ESC);
  assert.equal(outbox[1]['data-outbox-id'], 'o2');
  assert.ok(html.includes('<td>' + ATTACK_ESC + '</td>'));
  assert.ok(html.includes('<td>pending</td>'));
  assert.ok(html.includes('data-table="runs"'));
  assert.ok(html.includes('data-table="outbox"'));
  assert.ok(html.includes('data-workbench="runtime-trace"'));
  assert.equal(html.includes(ATTACK), false);
  assert.equal(tags(tokens, 'table').length, 2);
  assert.equal(tags(tokens, 'thead').length, 2);
  assert.equal(tags(tokens, 'tbody').length, 2);

  const empty = renderRuntimeTrace({ runs: [], outbox: [] });
  assert.ok(empty.includes('data-empty="true" data-empty-of="runs"'));
  assert.ok(empty.includes('data-empty="true" data-empty-of="outbox"'));
  assert.ok(empty.includes('No runs yet.'));
  assert.ok(empty.includes('No outbox events.'));
  assert.ok(renderRuntimeTrace().includes('data-empty-of="runs"'));
  const onlyRuns = renderRuntimeTrace({ runs: [{ id: 'r', kind: 'k', status: 'ok' }], outbox: [] });
  assert.ok(onlyRuns.includes('data-table="runs"'));
  assert.equal(onlyRuns.includes('data-table="outbox"'), false);
  const onlyOutbox = renderRuntimeTrace({ runs: [], outbox: [{ id: 'o', eventType: 'e', subjectId: 's', revision: 1 }] });
  assert.ok(onlyOutbox.includes('data-table="outbox"'));
  assert.equal(onlyOutbox.includes('data-table="runs"'), false);
  assertSafeMarkup(onlyOutbox, 'runtime-trace only outbox');
});

test('controls: checkbox checked mirrors enabled, override/default/owner/id/title text and data attrs are visible, escaped and read-only', () => {
  const dto = deepFreeze({
    enabled: 2, disabled: 2,
    switches: [
      { id: 'memory.pack', title: 'Memory ' + ATTACK, owner: ATTACK, default: true, enabled: true, override: null },
      { id: 'ui.inbox', title: 'Inbox', owner: 'ui-shell', default: true, enabled: false, override: false },
      { id: 'ui.controls', title: 'Controls', owner: 'ui-shell', default: false, enabled: true, override: true },
      { id: 'ui.weird', title: ATTACK, owner: 'x', default: false, enabled: false, override: ATTACK },
    ],
  });
  const html = renderControls(dto);
  const tokens = assertSafeMarkup(html, 'controls attack');
  const lis = tokens.filter((t) => t.name === 'li' && !t.closing && t.attrs.some(([k]) => k === 'data-switch-id'));
  assert.equal(lis.length, 4);
  const inputs = tags(tokens, 'input');
  assert.equal(inputs.length, 4);
  assert.ok(inputs.every((i) => i['data-command'] === 'controls.setEnabled'));
  assert.deepEqual(inputs.map((i) => i['data-switch-id']), ['memory.pack', 'ui.inbox', 'ui.controls', 'ui.weird']);
  assert.deepEqual(inputs.map((i) => i['data-enabled']), ['true', 'false', 'true', 'false']);
  assert.deepEqual(inputs.map((i) => Object.hasOwn(i, 'checked')), [true, false, true, false]);
  assert.deepEqual(inputs.map((i) => i['aria-label']), [escapeHtml('Memory ' + ATTACK), 'Inbox', 'Controls', ATTACK_ESC]);
  assert.deepEqual(inputs.map((i) => i.class), [undefined, undefined, undefined, undefined]);
  const ownerRows = lis.map(attrsOf);
  assert.deepEqual(ownerRows.map((r) => r['data-override']), ['', 'false', 'true', ATTACK_ESC]);
  assert.ok(html.includes('data-workbench="controls"'));
  assert.ok(html.includes('2 enabled · 2 disabled'));
  assert.ok(html.includes('data-switch-id="memory.pack"'));
  assert.ok(html.includes('data-command="controls.setEnabled"'));
  assert.ok(html.includes('<span class="engram-switch-title">' + escapeHtml('Memory ' + ATTACK) + '</span>'));
  assert.ok(html.includes(' · owner ' + ATTACK_ESC + ' · default on · override none · enabled</p>'));
  assert.ok(html.includes('ui.inbox · owner ui-shell · default on · override off · disabled</p>'));
  assert.ok(html.includes('ui.controls · owner ui-shell · default off · override on · enabled</p>'));
  assert.ok(html.includes('ui.weird · owner x · default off · override on · disabled</p>'));
  assert.equal((html.match(/· enabled<\/p>/g) || []).length, 2);
  assert.equal((html.match(/· disabled<\/p>/g) || []).length, 2);
  assert.equal(html.includes(ATTACK), false);
  assert.equal(tags(tokens, 'button').length, 0, 'controls uses checkbox inputs, not buttons');

  const escapedSummary = renderControls({ enabled: ATTACK, disabled: ATTACK, switches: [] });
  assert.ok(escapedSummary.includes('data-empty="true"'));
  assert.ok(escapedSummary.includes('>' + ATTACK_ESC + ' enabled · ' + ATTACK_ESC + ' disabled</p>'));
  assert.ok(escapedSummary.includes('No switches registered.'));
  assert.ok(renderControls().includes('data-empty="true"'));
});

test('star-map panel: canvas shell attributes, aria-label, default options, theme legend and hashed colour are safe for any DTO/option text', () => {
  const dto = deepFreeze({
    themes: [{ id: ATTACK, label: ATTACK, count: ATTACK }],
    nodes: [{ id: 'n1' }, { id: 'n2' }],
    edges: [{ id: 'e1' }],
  });
  const html = renderStarMapPanel(dto, { layout: 'layers', width: 800, height: 600 });
  const tokens = assertSafeMarkup(html, 'star-map attack');
  const canvas = tags(tokens, 'canvas');
  assert.equal(canvas.length, 1);
  const c = canvas[0];
  assert.equal(c['data-engram-star-map'], 'true');
  assert.equal(c['data-layout'], 'layers');
  assert.equal(c.width, '800');
  assert.equal(c.height, '600');
  assert.equal(c.tabindex, '0');
  assert.equal(c.role, 'img');
  assert.equal(c['aria-label'], 'Knowledge star map with 2 nodes in 1 themes. Theme list below gives a text alternative.');
  assert.equal(HTMLTagCloseCount(html), 2, 'one canvas open + close');
  const swatches = tokens.filter((t) => t.name === 'span' && t.attrs.some(([k]) => k === 'style')).map(attrsOf);
  assert.equal(swatches.length, 1);
  assert.equal(swatches[0].style, 'background-color:' + themeColor(ATTACK));
  assert.match(themeColor(ATTACK), /^hsl\([0-9]{1,3}, [0-9]{1,2}%, [0-9]{1,2}%\)$/);
  assert.ok(html.includes('data-theme-id="' + ATTACK_ESC + '"'));
  assert.ok(html.includes('<summary>Theme legend</summary>'));
  assert.ok(html.includes('class="engram-legend"'));
  assert.ok(html.includes('data-workbench="star-map"'));
  assert.ok(html.includes('2 nodes · 1 relations · 1 themes'));
  assert.ok(html.includes('<li data-theme-id="' + ATTACK_ESC + '"><span class="engram-swatch" style="background-color:' + themeColor(ATTACK) + '"></span>' + ATTACK_ESC + ' <span class="engram-count">' + ATTACK_ESC + '</span></li>'));
  assert.equal(html.includes(ATTACK), false);
  assert.equal(html.includes('data-command'), false, 'star-map panel declares no action commands');

  const defaults = renderStarMapPanel({ themes: [], nodes: [], edges: [] });
  const dc = tags(assertSafeMarkup(defaults, 'star-map defaults'), 'canvas')[0];
  assert.equal(dc['data-layout'], 'orbit');
  assert.equal(dc.width, '960');
  assert.equal(dc.height, '640');
  assert.equal(dc['aria-label'], 'Knowledge star map with 0 nodes in 0 themes. Theme list below gives a text alternative.');
  assert.ok(defaults.includes('<summary>Theme legend</summary>'));
  assert.ok(defaults.includes('0 nodes · 0 relations · 0 themes'));

  const attackedOptions = renderStarMapPanel({ themes: [], nodes: [], edges: [] }, { layout: ATTACK, width: ATTACK, height: ATTACK });
  const ac = tags(assertSafeMarkup(attackedOptions, 'star-map options attack'), 'canvas')[0];
  assert.equal(ac['data-layout'], ATTACK_ESC);
  assert.equal(ac.width, ATTACK_ESC);
  assert.equal(ac.height, ATTACK_ESC);
  assert.equal(ac['aria-label'], 'Knowledge star map with 0 nodes in 0 themes. Theme list below gives a text alternative.');
  assert.equal(attackedOptions.includes(ATTACK), false);
});

// count a literal open+close pair without assuming surrounding whitespace
function HTMLTagCloseCount(html) {
  return (html.match(/<canvas\b/g) || []).length + (html.match(/<\/canvas>/g) || []).length;
}

test('renderWorkbench dispatches all seven contribution ids, passes options only to star-map, and rejects every unknown/prototype name with UiShellError UI_UNKNOWN_VIEW', () => {
  const dtoByView = {
    home: { todos: { total: 0, items: [] }, domains: {}, switches: { total: 0, enabled: 0, disabled: 0, overridden: 0, criticalOff: [] }, anomalies: { total: 0, jobs: { status: 'unavailable', failed: [] }, items: [] } },
    'knowledge-tree': { themes: [] }, inbox: { total: 0, items: [] }, 'skill-manager': { total: 0, items: [] },
    'runtime-trace': { runs: [], outbox: [] }, controls: { enabled: 0, disabled: 0, switches: [] },
  };
  assert.equal(renderWorkbench('knowledge-tree', dtoByView['knowledge-tree']), renderKnowledgeTree(dtoByView['knowledge-tree']));
  assert.equal(renderWorkbench('inbox', dtoByView.inbox), renderInbox(dtoByView.inbox));
  assert.equal(renderWorkbench('skill-manager', dtoByView['skill-manager']), renderSkillManager(dtoByView['skill-manager']));
  assert.equal(renderWorkbench('runtime-trace', dtoByView['runtime-trace']), renderRuntimeTrace(dtoByView['runtime-trace']));
  assert.equal(renderWorkbench('controls', dtoByView.controls), renderControls(dtoByView.controls));
  assert.ok(renderWorkbench('home', dtoByView.home).includes('data-workbench="home"'));
  const starDto = { themes: [], nodes: [], edges: [] };
  assert.equal(renderWorkbench('star-map', starDto, { layout: 'layers', width: 800, height: 600 }), renderStarMapPanel(starDto, { layout: 'layers', width: 800, height: 600 }));
  assert.equal(renderWorkbench('star-map', starDto), renderStarMapPanel(starDto, {}));
  assert.equal(renderWorkbench('controls', dtoByView.controls, { layout: 'layers', width: 800 }), renderControls(dtoByView.controls), 'non-star views ignore options');
  // undefined DTOs still produce the empty shell rather than throwing
  for (const name of ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls', 'star-map']) {
    assert.ok(renderWorkbench(name).includes('data-workbench="' + name + '"'), 'undefined DTO renders empty ' + name);
  }
  for (const bad of ['nope', '', 'INBOX', 'star-map ', 'star-map/x', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', undefined, null, 0, 42, true, {}, ['inbox'], Symbol('x')]) {
    assert.throws(() => renderWorkbench(bad, {}), (error) => {
      assert.ok(error instanceof UiShellError, 'unknown view must use UiShellError, got ' + error.name + ' for ' + String(bad));
      assert.equal(error.name, 'UiShellError');
      assert.equal(error.code, 'UI_UNKNOWN_VIEW');
      assert.ok(error.message.startsWith('unknown view: '));
      return true;
    }, 'unknown view: ' + String(bad));
  }
});

test('normalizeLocalRequest parses query only, ignores fragments, decodes/trims, defaults blanks, is frozen and rejects non-strings with UiShellError UI_INVALID', () => {
  const cases = [
    ['', 'star-map'], ['?view=inbox', 'inbox'], ['?view=inbox#frag', 'inbox'], ['#?view=inbox', 'star-map'],
    ['?view=inbox#?view=controls', 'inbox'], ['?x=1&view=controls&y=2', 'controls'], ['?view=inbox&view=controls', 'inbox'],
    ['?view=%E4%B8%AD', '中'], ['?view=a+b', 'a b'], ['?view=a%26b', 'a&b'], ['?view=a%23b', 'a#b'],
    ['?view=%20%20', 'star-map'], ['?view=', 'star-map'], ['?view', 'star-map'], ['?view=+', 'star-map'],
    ['page?view=inbox', 'inbox'], ['?view=inbox?x=1', 'inbox?x=1'], ['?VIEW=inbox', 'star-map'], ['?view=INBOX', 'INBOX'],
    ['?view=' + encodeURIComponent(ATTACK), ATTACK], ['?view=%ZZ', '%ZZ'], ['?view=__proto__', '__proto__'], ['?view=constructor', 'constructor'],
  ];
  for (const [url, expected] of cases) {
    const result = normalizeLocalRequest(url);
    assert.deepEqual({ ...result }, { view: expected }, 'url ' + JSON.stringify(url));
    assert.deepEqual(Object.keys(result), ['view']);
    assert.equal(Object.isFrozen(result), true, 'normalized request is frozen');
  }
  assert.equal(normalizeLocalRequest().view, 'star-map');
  assert.equal(normalizeLocalRequest(undefined).view, 'star-map');
  assert.notEqual(normalizeLocalRequest('?view=inbox'), normalizeLocalRequest('?view=inbox'), 'a fresh frozen result per call');
  for (const bad of [null, 42, true, {}, [], ['?view=inbox'], new String('?view=inbox'), () => '?view=inbox']) {
    assert.throws(() => normalizeLocalRequest(bad), (error) => error instanceof UiShellError && error.name === 'UiShellError' && error.code === 'UI_INVALID' && error.message === 'local request URL must be a string', 'bad url ' + String(bad));
  }
});

test('local page enabled: complete well-formed document, escaped title/nav/panel, active link aria-current, switch summary, no script/network/external resource', () => {
  const contributions = [
    { id: 'inbox', title: 'Inbox ' + ATTACK, enabled: true },
    { id: 'star-map', title: 'Star map', enabled: true },
    { id: 'controls', title: 'Controls', enabled: false },
  ];
  const boot = { enabled: true, version: 1, contributions, switchManifest: [{ id: 'a', enabled: true }, { id: 'b', enabled: false }, { id: 'c', enabled: true }] };
  const dto = { total: 1, items: [{ id: 'm1', typeId: 'memory.fact', state: 'candidate', revision: 1, title: 'T ' + ATTACK, excerpt: 'E', theme: 'th', actions: ['promote', 'retire'] }] };
  const calls = [];
  const options = { limit: 1 };
  const shell = {
    bootstrap() { calls.push(['bootstrap']); return boot; },
    getView(name, passed) { calls.push(['getView', name, passed]); return { enabled: true, view: name, data: dto }; },
  };
  const html = renderLocalPage({ uiShell: shell, active: 'inbox', options });
  assert.deepEqual(calls, [['bootstrap'], ['getView', 'inbox', options]], 'bootstrap once then getView(active, options identity)');
  assert.equal(calls[1][2], options);
  assert.ok(html.startsWith('<!doctype html>\n<html lang="zh-CN" data-engram-local-app="true"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'));
  assert.ok(html.includes('<title>Engram · Inbox ' + ATTACK_ESC + '</title>'));
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('color-scheme:dark'));
  assert.ok(html.includes('</style></head>'));
  assert.ok(html.includes('<body data-view="inbox">'));
  assert.ok(html.includes('<main id="engram-main" data-view="inbox" data-view-state="enabled">'));
  assert.ok(html.includes('data-workbench="inbox"'));
  assert.ok(html.includes('2 / 3 switches enabled'));
  assert.ok(html.includes('Local UI preview. Reads come from View API; write buttons are wired by the host adapter (K8).'));
  assert.ok(html.includes('</footer></div></body></html>'));
  assert.ok(html.includes('data-command="memory.promote"'));

  const tokens = assertSafeMarkup(html, 'local page enabled');
  const anchors = tags(tokens, 'a');
  assert.deepEqual(anchors.map((a) => a.href), ['?view=inbox', '?view=star-map']);
  assert.deepEqual(anchors.map((a) => a['data-view']), ['inbox', 'star-map']);
  assert.equal(anchors[0]['aria-current'], 'page');
  assert.equal(anchors[1]['aria-current'], undefined);
  const spans = tokens.filter((t) => t.name === 'span' && t.attrs.some(([k]) => k === 'data-disabled-view')).map(attrsOf);
  assert.equal(spans.length, 1);
  assert.equal(spans[0]['data-disabled-view'], 'controls');
  assert.equal(spans[0]['aria-disabled'], 'true');
  assert.equal(html.includes('href="?view=controls"'), false, 'disabled view is never linked');
  assert.ok(html.includes('<nav aria-label="Workbenches"><ul class="engram-tabs"><li><a href="?view=inbox" data-view="inbox" aria-current="page">Inbox ' + ATTACK_ESC + '</a></li><li><a href="?view=star-map" data-view="star-map">Star map</a></li><li><span class="engram-tab-disabled" aria-disabled="true" data-disabled-view="controls">Controls</span></li></ul></nav>'));
  assert.equal((html.match(/aria-current="page"/g) || []).length, 2, 'one nav aria-current + the CSS selector only');

  assert.equal(html.includes(ATTACK), false);
  for (const forbidden of ['<script', '<link', '<iframe', '<object', '<embed', '<form', '<img', '<svg', 'http://', 'https://', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', '@import', 'url(', 'javascript:']) {
    assert.equal(html.includes(forbidden), false, 'local page must not contain ' + forbidden);
  }
  assert.equal(tags(tokens, 'script').length, 0);
  assert.equal(tags(tokens, 'link').length, 0);
  assert.equal(tags(tokens, 'canvas').length, 0, 'inbox page has no star-map canvas');
  assert.equal(tags(tokens, 'style').length, 1);
  assert.equal(tokens.filter((t) => t.name === 'html' && !t.closing).length, 1);
  assert.equal(tags(tokens, 'main').length, 1);
  assert.equal(tags(tokens, 'nav').length, 1);
  assert.equal(tags(tokens, 'h1').length, 1);
});

test('local page disabled / shell-disabled / unknown states show explicit notices, never render panel content, and mark the disabled tab without aria-current', () => {
  const mk = (boot, viewResult) => {
    const calls = [];
    return {
      calls,
      shell: {
        bootstrap() { calls.push(['bootstrap']); return boot; },
        getView(name, options) { calls.push(['getView', name, options]); return viewResult ?? { enabled: false, view: name, data: null, reason: 'disabled by feature switch' }; },
      },
    };
  };

  // disabled workbench: no panel, explicit switchId notice, disabled tab span, no aria-current anywhere
  const disabled = mk({ enabled: true, contributions: [{ id: 'inbox', title: 'Inbox', enabled: false, switchId: 'ui.inbox' }, { id: 'star-map', title: 'Star map', enabled: true }], switchManifest: [{ enabled: true }] });
  const dhtml = renderLocalPage({ uiShell: disabled.shell, active: 'inbox' });
  const dt = assertSafeMarkup(dhtml, 'local page disabled');
  assert.ok(dhtml.includes('<main id="engram-main" data-view="inbox" data-view-state="disabled">'));
  assert.ok(dhtml.includes('This workbench is disabled by its feature switch. ui.inbox'));
  assert.equal(dhtml.includes('data-workbench="inbox"'), false);
  assert.equal(dhtml.includes('data-command="memory.promote"'), false);
  assert.equal(dhtml.replace(/<style>[\s\S]*?<\/style>/g, '').includes('aria-current'), false, 'the disabled active tab must not be current');
  assert.equal(tags(dt, 'a').length, 1);
  assert.deepEqual(tags(dt, 'a').map((a) => a.href), ['?view=star-map']);
  const dspan = dt.filter((t) => t.name === 'span' && t.attrs.some(([k]) => k === 'data-disabled-view')).map(attrsOf);
  assert.equal(dspan.length, 1);
  assert.equal(dspan[0]['data-disabled-view'], 'inbox');
  assert.equal(dspan[0]['aria-disabled'], 'true');
  assert.equal(dspan[0]['aria-current'], undefined);

  // shell-disabled: master banner, no panel/canvas, no links, every contribution shown as a disabled span
  const shellOff = mk({ enabled: false, contributions: [{ id: 'inbox', title: 'Inbox', enabled: false }, { id: 'star-map', title: 'Star map', enabled: false }], switchManifest: [{ enabled: true }] });
  const shtml = renderLocalPage({ uiShell: shellOff.shell, active: 'star-map' });
  const st = assertSafeMarkup(shtml, 'local page shell-disabled');
  assert.ok(shtml.includes('<main id="engram-main" data-view="star-map" data-view-state="shell-disabled">'));
  assert.ok(shtml.includes('The UI shell is disabled. Re-enable ui.shell through the host or feature hub.'));
  assert.equal(shtml.includes('data-workbench'), false);
  assert.equal(shtml.includes('data-engram-star-map'), false);
  assert.equal(shtml.replace(/<style>[\s\S]*?<\/style>/g, '').includes('aria-current'), false);
  assert.equal(tags(st, 'a').length, 0);
  const sdisabled = st.filter((t) => t.name === 'span' && t.attrs.some(([k]) => k === 'data-disabled-view')).map(attrsOf);
  assert.deepEqual(sdisabled.map((s) => s['data-disabled-view']), ['inbox', 'star-map']);
  assert.ok(sdisabled.every((s) => s['aria-disabled'] === 'true'));

  // unknown view: notice includes the escaped active, no getView call, no panel, other links get no aria-current
  const unknown = mk({ enabled: true, contributions: [{ id: 'inbox', title: 'Inbox', enabled: true }], switchManifest: [] });
  const uhtml = renderLocalPage({ uiShell: unknown.shell, active: 'not-a-view' });
  const ut = assertSafeMarkup(uhtml, 'local page unknown');
  assert.ok(uhtml.includes('<main id="engram-main" data-view="not-a-view" data-view-state="unknown">'));
  assert.ok(uhtml.includes('Unknown workbench: not-a-view'));
  assert.equal(uhtml.includes('data-workbench'), false);
  assert.equal(uhtml.replace(/<style>[\s\S]*?<\/style>/g, '').includes('aria-current'), false);
  assert.equal(unknown.calls.filter((c) => c[0] === 'getView').length, 0, 'unknown view never calls getView');
  assert.equal(tags(ut, 'a').length, 1);
  assert.equal(tags(ut, 'a')[0]['aria-current'], undefined);

  // URL-parameter injection: the value normalizeLocalRequest decodes is escaped in every context
  const normalized = normalizeLocalRequest('?view=' + encodeURIComponent(ATTACK));
  const phtml = renderLocalPage({ uiShell: unknown.shell, active: normalized.view });
  assertSafeMarkup(phtml, 'local page url attack');
  assert.ok(phtml.includes('data-view-state="unknown"'));
  assert.ok(phtml.includes('Unknown workbench: ' + ATTACK_ESC));
  assert.ok(phtml.includes('<title>Engram · ' + ATTACK_ESC + '</title>'));
  assert.ok(phtml.includes('<body data-view="' + ATTACK_ESC + '">'));
  assert.equal(phtml.includes('<svg'), false);
  assert.equal(phtml.includes(ATTACK), false);
  assert.equal(unknown.calls.filter((c) => c[0] === 'getView').length, 0);

  // prototype-chain names are just unknown strings
  for (const proto of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    const ph = renderLocalPage({ uiShell: unknown.shell, active: proto });
    assertSafeMarkup(ph, 'local page prototype name ' + proto);
    assert.ok(ph.includes('data-view-state="unknown"'));
    assert.ok(ph.includes('Unknown workbench: ' + proto));
    assert.equal(ph.includes('data-workbench'), false);
  }
});

test('renderLocalPage rejects bad arguments, bad uiShell/boot manifests and bad active values with UiShellError codes', () => {
  const goodBoot = { enabled: true, version: 1, contributions: [], switchManifest: [] };
  const goodShell = { bootstrap: () => goodBoot, getView: () => ({ enabled: false, data: null }) };
  for (const args of [undefined, {}, null, 'x', 5, [], { uiShell: null }, { uiShell: {} }, { uiShell: { bootstrap: () => goodBoot } }, { uiShell: { getView: () => null } }, { uiShell: { bootstrap: 1, getView: 2 } }]) {
    assert.throws(() => renderLocalPage(args), (e) => e instanceof UiShellError && e.name === 'UiShellError' && e.code === 'UI_INVALID' && e.message === 'renderLocalPage needs uiShell', 'args ' + String(args));
  }
  for (const badBoot of [undefined, null, {}, 'x', { contributions: [], switchManifest: null }, { contributions: null, switchManifest: [] }, { contributions: [], switchManifest: 'x' }, { contributions: {}, switchManifest: [] }]) {
    assert.throws(() => renderLocalPage({ uiShell: { bootstrap: () => badBoot, getView: () => ({ enabled: false, data: null }) }, active: 'inbox' }), (e) => e instanceof UiShellError && e.name === 'UiShellError' && e.code === 'UI_INVALID' && e.message === 'uiShell.bootstrap() returned an invalid manifest', 'boot ' + JSON.stringify(badBoot));
  }
  for (const badActive of ['', null, 0, false, {}, [], ['inbox']]) {
    assert.throws(() => renderLocalPage({ uiShell: goodShell, active: badActive }), (e) => e instanceof UiShellError && e.name === 'UiShellError' && e.code === 'UI_UNKNOWN_VIEW' && e.message === 'active view must be a non-empty string', 'active ' + String(badActive));
  }
  // unknown is not an exception
  const unknown = renderLocalPage({ uiShell: goodShell, active: 'x' });
  assert.ok(unknown.includes('data-view-state="unknown"'));
});

test('renderLocalPage touches only bootstrap/getView on uiShell, never mutates the service or arguments, and a real UiShell with stub View API stays read-only across states', () => {
  const log = [];
  let setCount = 0;
  const boot = { enabled: true, version: 1, contributions: [{ id: 'inbox', title: 'Inbox', enabled: true }], switchManifest: [{ id: 'a', enabled: true }] };
  const target = {
    bootstrap() { log.push('bootstrap'); return boot; },
    getView(name) { log.push('getView:' + name); return { enabled: true, view: name, data: { total: 0, items: [] } }; },
    listContributions() { throw new Error('listContributions must not be called'); },
    registerContribution() { throw new Error('registerContribution must not be called'); },
  };
  const shell = new Proxy(target, {
    get(t, key) { if (typeof key === 'string') log.push('get:' + key); return t[key]; },
    set() { setCount += 1; return false; },
    defineProperty() { setCount += 1; return false; },
  });
  const options = { limit: 2 };
  const args = { uiShell: shell, active: 'inbox', options };
  const optionsBefore = JSON.stringify(options);
  const bootBefore = JSON.stringify(boot);
  const html = renderLocalPage(args);
  assert.ok(html.includes('data-workbench="inbox"'));
  assert.deepEqual(log.filter((entry) => entry.startsWith('get:') && entry !== 'get:bootstrap' && entry !== 'get:getView'), [], 'no uiShell member other than bootstrap/getView is read');
  assert.equal(log.filter((entry) => entry === 'bootstrap').length, 1);
  assert.deepEqual(log.filter((entry) => entry.startsWith('getView:')), ['getView:inbox']);
  assert.equal(setCount, 0);
  assert.equal(JSON.stringify(options), optionsBefore);
  assert.equal(JSON.stringify(boot), bootBefore);

  // real UiShell class + stub View API/switch hub: listContributions/hub snapshot untouched
  let hubEnabled = true;
  const hubSnapshot = () => [{ id: 'ui.shell', enabled: hubEnabled }, { id: 'ui.inbox', enabled: true }, { id: 'ui.controls', enabled: false }];
  const switches = { isEnabled(id) { return id === 'ui.shell' ? hubEnabled : id === 'ui.controls' ? false : true; }, snapshot: () => hubSnapshot() };
  const viewCalls = [];
  const viewApi = { getView(name, options) { viewCalls.push([name, options]); return { total: 0, items: [] }; } };
  const ui = new UiShell({ viewApi, switches });
  const contributionsBefore = JSON.stringify(ui.listContributions());
  const bootSnapshot = JSON.stringify(ui.bootstrap());
  const enabledPage = renderLocalPage({ uiShell: ui, active: 'inbox' });
  assert.ok(enabledPage.includes('data-view-state="enabled"'));
  assert.ok(enabledPage.includes('data-workbench="inbox"'));
  assert.deepEqual(viewCalls, [['inbox', {}]]);
  assert.equal(JSON.stringify(ui.listContributions()), contributionsBefore);
  assert.equal(JSON.stringify(ui.bootstrap()), bootSnapshot);
  const callsBefore = viewCalls.length;
  const unknownPage = renderLocalPage({ uiShell: ui, active: 'nope' });
  assert.ok(unknownPage.includes('data-view-state="unknown"'));
  assert.equal(viewCalls.length, callsBefore, 'unknown view does not reach the View API');
  const disabledPage = renderLocalPage({ uiShell: ui, active: 'controls' });
  assert.ok(disabledPage.includes('data-view-state="disabled"'));
  assert.equal(disabledPage.includes('data-workbench'), false);
  assert.equal(viewCalls.length, callsBefore, 'a switch-disabled view does not reach the View API');
  assert.equal(JSON.stringify(ui.listContributions()), contributionsBefore);
  hubEnabled = false;
  const offPage = renderLocalPage({ uiShell: ui, active: 'inbox' });
  assert.ok(offPage.includes('data-view-state="shell-disabled"'));
  assert.equal(offPage.includes('data-workbench'), false);
  assert.equal(viewCalls.length, callsBefore);
  hubEnabled = true;
  assert.equal(JSON.stringify(ui.listContributions()), contributionsBefore, 'registry is identical again once the hub is restored (rendering never mutated it)');
});

test('[REGRESSION] renderLocalPage snapshots argument getters once: the first-read active/options win (was [DEFECT] on fb3788f: both were read twice)', () => {
  // Plan acceptance: "参数 getter 快照". On fb3788f local-app.js:50 read a.active twice and a.options twice.
  const seen = [];
  const shell = {
    bootstrap: () => ({ enabled: true, version: 1, contributions: [{ id: 'inbox', title: 'Inbox', enabled: true }, { id: 'controls', title: 'Controls', enabled: true }], switchManifest: [] }),
    getView(name, options) { seen.push([name, options]); return { enabled: true, view: name, data: { total: 0, items: [], switches: [] } }; },
  };
  let activeReads = 0;
  let optionsReads = 0;
  const firstOptions = { limit: 1 };
  const secondOptions = { limit: 2 };
  const args = {
    uiShell: shell,
    get active() { activeReads += 1; return activeReads === 1 ? 'inbox' : 'controls'; },
    get options() { optionsReads += 1; return optionsReads === 1 ? firstOptions : secondOptions; },
  };
  const html = renderLocalPage(args);
  assert.equal(activeReads, 1, 'active getter must be read exactly once');
  assert.equal(optionsReads, 1, 'options getter must be read exactly once');
  assert.ok(html.includes('<body data-view="inbox">'), 'the first-read active (inbox) is the one rendered');
  assert.deepEqual(seen.map((entry) => entry[0]), ['inbox']);
  assert.equal(seen[0][1], firstOptions, 'the first-read options object is the one handed to getView');
});

test('live kernel: malicious memory text/title reach inbox and local page as escaped text; switch states gate panels; rendering mutates neither hub nor graph', async (t) => {
  const b = await boot(t);
  b.memory.capture({ text: 'live text ' + ATTACK, title: 'Live ' + ATTACK });
  const snapshot = () => JSON.stringify([b.switches.snapshot(), b.graph.listNodes({}), b.graph.listOutbox({}), b.governance.listRuns({})]);
  const before = snapshot();
  const page = renderLocalPage({ uiShell: b.ui, active: 'inbox' });
  assert.ok(page.includes('data-view-state="enabled"'));
  assert.ok(page.includes('data-workbench="inbox"'));
  assert.ok(page.includes('data-command="memory.promote"'));
  assert.ok(page.includes('&lt;svg'), 'the malicious title/excerpt is escaped and visible as text');
  assert.equal(page.includes('<svg'), false);
  assert.equal(page.includes('<script'), false);
  assertSafeMarkup(page, 'live local page inbox');
  const tree = renderLocalPage({ uiShell: b.ui, active: 'knowledge-tree' });
  assert.ok(tree.includes('data-view-state="enabled"'));
  assert.ok(tree.includes('data-workbench="knowledge-tree"'));
  assert.ok(tree.includes('&lt;svg'));
  assert.equal(tree.includes('<svg'), false);
  assertSafeMarkup(tree, 'live local page knowledge-tree');
  const star = renderLocalPage({ uiShell: b.ui, active: 'star-map' });
  assert.ok(star.includes('data-engram-star-map="true"'));
  assert.ok(star.includes('data-view-state="enabled"'));
  assertSafeMarkup(star, 'live local page star-map');
  assert.equal(snapshot(), before, 'rendering the local pages only reads View API; hub/graph/outbox/runs are unchanged');

  b.switches.setEnabled('ui.inbox', false);
  const disabled = renderLocalPage({ uiShell: b.ui, active: 'inbox' });
  assert.ok(disabled.includes('data-view-state="disabled"'));
  // real UiShell contributions carry switchId (not uiSwitch): the generic notice is what a real disabled page shows
  assert.ok(disabled.includes('This workbench is disabled by its feature switch.'));
  assert.equal(disabled.includes('data-workbench="inbox"'), false);
  assert.equal(disabled.includes('data-command="memory.promote"'), false);
  b.switches.setEnabled('ui.inbox', true);
  b.switches.setEnabled('ui.shell', false);
  const off = renderLocalPage({ uiShell: b.ui, active: 'star-map' });
  assert.ok(off.includes('data-view-state="shell-disabled"'));
  assert.equal(off.includes('data-engram-star-map'), false);
  assert.equal(off.includes('data-workbench'), false);
  b.switches.setEnabled('ui.shell', true);
  const back = renderLocalPage({ uiShell: b.ui, active: 'star-map' });
  assert.ok(back.includes('data-view-state="enabled"'));
});
