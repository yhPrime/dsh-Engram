// M7.1 B: ui-shell rule review directory and empty-pending gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderInbox, renderControls } from '../src/index.js';

const DIGEST = 'a'.repeat(64);
function ruleItem(id, state, over = {}) {
  const actions = state === 'draft' ? ['activate', 'retire'] : state === 'active' ? ['retire'] : [];
  return { id, typeId: 'rule.directive', schemaVersion: 1, state, revision: 1, title: '规则 ' + id, text: '完整规则正文 ' + id, excerpt: '摘录 ' + id, scope: 'project', environment: 'production', conditional: false, validFrom: '2026-12-26T00:00:00Z', validUntil: '2027-12-26T00:00:00Z', updatedAt: '2026-12-27T00:00:00.000Z', actions, confirmationDigest: DIGEST, confirmation: state === 'active' ? { reviewer: 'alice', confirmedAt: '2026-12-27T01:00:00.000Z', draftRevision: 1 } : null, ...over };
}
function rulesDto(items, counts, capabilities = { canActivate: true, canRetire: true }, total = items.length) {
  return { total, counts: counts || { draft: items.filter((i) => i.state === 'draft').length, active: items.filter((i) => i.state === 'active').length, superseded: items.filter((i) => i.state === 'superseded').length, retired: items.filter((i) => i.state === 'retired').length }, state: null, items, capabilities };
}
function dto(rules, extra = {}) { return { generatedAt: '2026-12-27T00:00:00.000Z', total: 0, items: [], experience: { total: 0, items: [], sources: [] }, rules, ...extra }; }

test('rule review directory renders with counts even when pending items are empty', () => {
  const items = [ruleItem('d1', 'draft'), ruleItem('a1', 'active', { revision: 2 }), ruleItem('s1', 'superseded'), ruleItem('r1', 'retired')];
  const html = renderInbox(dto(rulesDto(items)));
  assert.match(html, /data-workbench="inbox"/);
  assert.match(html, /data-empty="true"/);
  assert.ok(html.includes('Nothing to review.'));
  assert.match(html, /data-workbench="rule-review"/);
  assert.ok(html.includes('data-engram-rule-review="true"'));
  assert.ok(html.includes('data-rule-total="4"'));
  for (const state of ['draft', 'active', 'superseded', 'retired']) assert.ok(html.includes('data-rule-counts-' + state + '="1"'), state + ' count');
  assert.equal(html.split('data-rule-id="').length - 1, 4);
  assert.ok(html.includes('data-state="draft"') && html.includes('data-state="active"') && html.includes('data-state="superseded"') && html.includes('data-state="retired"'));
});

test('rule cards show full text, metadata and capability-gated draft/active actions with digest binding', () => {
  const draft = ruleItem('draft-1', 'draft', { revision: 4, conditional: true, text: '第一行完整规则。\n第二行结尾。', title: '标题 <T>', scope: 'project', environment: 'production', confirmationDigest: digit(4) });
  const html = renderInbox(dto(rulesDto([draft])));
  assert.ok(html.includes('data-rule-id="draft-1"'));
  assert.ok(html.includes('data-state="draft"'));
  assert.ok(html.includes('data-revision="4"'));
  assert.ok(html.includes('data-confirmation-digest="' + digit(4) + '"'));
  assert.ok(html.includes('data-conditional="true"'));
  assert.ok(html.includes('第一行完整规则。\n第二行结尾。'), 'full untruncated text is rendered');
  assert.ok(html.includes('标题 &lt;T&gt;'));
  assert.ok(html.includes('Scope: project') && html.includes('Environment: production'));
  assert.ok(html.includes('Valid: 2026-12-26T00:00:00Z → 2027-12-26T00:00:00Z'));
  assert.ok(html.includes('Conditional rule'));
  assert.ok(html.includes('data-reviewer-input="true"'));
  const activate = html.match(/<button[^>]*data-command="rule\.activate"[^>]*>/);
  assert.ok(activate, 'draft with canActivate gets an activate control');
  assert.ok(activate[0].includes('data-node-id="draft-1"'));
  assert.ok(activate[0].includes('data-revision="4"'));
  assert.ok(activate[0].includes('data-confirmation-digest="' + digit(4) + '"'));
  assert.ok(activate[0].includes('data-requires-reviewer="true"'));
  assert.ok(html.includes('data-command="rule.retire"'));

  const activeHtml = renderInbox(dto(rulesDto([ruleItem('active-1', 'active', { revision: 5 })])));
  assert.ok(activeHtml.includes('data-command="rule.retire"'));
  assert.equal(activeHtml.includes('data-command="rule.activate"'), false);
  assert.equal(activeHtml.includes('data-reviewer-input="true"'), false);
  assert.ok(activeHtml.includes('Confirmed by alice at 2026-12-27T01:00:00.000Z (draft rev 1)'));
  for (const state of ['superseded', 'retired']) {
    const terminal = renderInbox(dto(rulesDto([ruleItem('t-' + state, state)])));
    assert.equal(terminal.includes('data-command="rule.'), false, state + ' has no action buttons');
  }

  const off = renderInbox(dto(rulesDto([ruleItem('draft-off', 'draft')], null, { canActivate: false, canRetire: true })));
  assert.equal(off.includes('data-command="rule.activate"'), false);
  assert.ok(off.includes('data-rule-activation-disabled="true"'));
  assert.ok(off.includes('data-command="rule.retire"'), 'retire remains available when only review is off');
  const bothOff = renderInbox(dto(rulesDto([ruleItem('draft-both-off', 'draft')], null, { canActivate: false, canRetire: false })));
  assert.ok(bothOff.includes('data-rule-activation-disabled="true"') && bothOff.includes('data-rule-retirement-disabled="true"'));
  assert.equal(bothOff.includes('data-command="rule.'), false);
});

test('empty rules use their own empty state and controls remains switches-only', () => {
  const empty = renderInbox(dto({ total: 0, counts: { draft: 0, active: 0, superseded: 0, retired: 0 }, state: null, items: [], capabilities: { canActivate: true, canRetire: true } }));
  assert.ok(empty.includes('data-engram-rules-empty="true"'));
  assert.ok(empty.includes('No rules yet.'));
  assert.ok(empty.includes('data-empty="true"') && empty.includes('Nothing to review.'));
  const old = renderInbox({ total: 0, items: [] });
  assert.equal(old.includes('data-workbench="rule-review"'), false, 'old fixture without rules keeps legacy output');
  assert.equal(old, '<section class="engram-panel" data-workbench="inbox" aria-labelledby="engram-inbox-title"><h2 id="engram-inbox-title">Review inbox</h2><p class="engram-summary" data-total="0">0 pending</p><p class="engram-empty" data-empty="true">Nothing to review.</p></section>');
  const controls = renderControls({ enabled: 1, disabled: 0, switches: [{ id: 'rule.review', title: 'Rule review', owner: 'rule-pack', default: true, enabled: true, override: null, dependsOn: [], effect: null }] });
  assert.ok(controls.includes('data-command="controls.setEnabled"'));
  assert.equal(controls.includes('rule.directive'), false);
  assert.equal(controls.includes('rule.activate'), false);
  assert.equal(controls.includes('data-engram-rule-review'), false);
  assert.equal(controls.includes('data-workbench="rule-review"'), false);
});

test('rule card fields are HTML-escaped and truncated rules show shown/total without inflating total', () => {
  const xss = '<img src=x onerror=alert(1)> & "quote" \'single\'';
  const evil = ruleItem('evil"><script>alert(1)</script>', 'draft', { title: xss, text: xss + '\n完整正文', scope: xss, environment: xss, revision: 3 });
  const html = renderInbox(dto(rulesDto([evil], { draft: 5, active: 0, superseded: 0, retired: 0 }, { canActivate: true, canRetire: true }, 5)));
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<script'), false);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quote&quot; &#39;single&#39;'));
  assert.ok(html.includes('data-rule-id="evil&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.ok(html.includes('data-rule-total="5"'));
  assert.ok(html.includes('1 of 5 rules shown'));
  assert.equal(html.includes('>5 rules shown'), false);
  assert.ok(html.includes('data-rule-counts-draft="5"'));
});

function digit(n) { return String(n).padStart(64, '0').replace(/^0(?=.)/, '0'); }
