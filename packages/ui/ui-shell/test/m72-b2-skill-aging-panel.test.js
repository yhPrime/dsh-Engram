// M7.2b2 S-6: read-only aging hints in renderSkillManager.
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSkillManager, renderInbox, renderControls } from '../src/panels.js';

function dto(itemOver = {}) {
  return { total: 1, items: [{ id: 's-1', name: 'Skill One', description: 'desc', state: 'draft', revision: 2, tags: ['x'], revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', size: 10 }], updatedAt: '2026-11-01T00:00:00.000Z', actions: ['activate', 'revise', 'retire'], ...itemOver }] };
}

test('b2-ui-1 renderSkillManager shows read-only draft age and advice with stable data attributes', () => {
  const html = renderSkillManager(dto({ ageDays: 40, staleAdvice: { action: 'retire', reason: 'draft-stale', thresholdDays: 30, ageDays: 40 }, actions: [] }));
  assert.ok(html.includes('data-skill-age-days="40"'));
  assert.ok(html.includes('Draft age 40 days'));
  assert.ok(html.includes('data-skill-stale-advice="draft-stale"'));
  assert.ok(html.includes('data-skill-stale-threshold="30"'));
  assert.ok(html.includes('data-skill-stale-days="40"'));
  assert.ok(html.includes('Retire suggested (advice only)'));
  assert.ok(html.includes('data-workbench-item="skill-manager"'));
  assert.equal(html.includes('data-command="skill.retire"'), false, 'advice never renders as a command button');
});

test('b2-ui-2 staleAdvice null shows age only and never a retire suggestion or automatic action', () => {
  const html = renderSkillManager(dto({ ageDays: 5, staleAdvice: null, actions: [] }));
  assert.ok(html.includes('data-skill-age-days="5"'));
  assert.ok(html.includes('Draft age 5 days'));
  assert.equal(html.includes('data-skill-stale-advice'), false);
  assert.equal(html.includes('Retire suggested'), false);
  assert.equal(/<button[^>]*>[^<]*retire/i.test(html), false, 'no retire button or auto-action appears');
  assert.equal(html.includes('<button'), false, 'no actions on this item means no buttons at all');
});

test('b2-ui-3 old DTOs without ageDays/staleAdvice keep the previous output and never crash', () => {
  const legacy = dto({ ageDays: undefined, staleAdvice: undefined });
  const html = renderSkillManager(legacy);
  assert.equal(typeof html, 'string'); assert.ok(html.length > 0, 'legacy fixture renders');
  assert.equal(html.includes('data-skill-age-days'), false);
  assert.equal(html.includes('data-skill-stale-advice'), false);
  assert.equal(html.includes('Draft age'), false);
  assert.ok(html.includes('revHash ' + 'a'.repeat(64)));
  assert.ok(html.includes('1 file'));
  assert.equal(renderSkillManager({ total: 0, items: [] }).includes('data-skill-age-days'), false);
  assert.equal(renderSkillManager({ items: [{ id: 's', state: 'active', ageDays: null, staleAdvice: null, tags: [], files: [], actions: [] }] }).includes('data-skill-age-days'), false);
});

test('b2-ui-4 malicious age, title and advice fields are HTML-escaped and never inject markup; other panels are unaffected', () => {
  const X = '<img src=x onerror=alert(1)>';
  const html = renderSkillManager(dto({ name: X, description: X, ageDays: X, staleAdvice: { action: X, reason: X, thresholdDays: X, ageDays: X }, tags: [X], actions: [] }));
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false, 'raw injected tag must not appear');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('data-skill-age-days="' + '&lt;img src=x onerror=alert(1)&gt;' + '"'));
  assert.ok(html.includes('data-skill-stale-advice="' + '&lt;img src=x onerror=alert(1)&gt;' + '"'));
  const script = renderSkillManager(dto({ name: '"><script>alert(1)</script>', ageDays: '"><script>alert(1)</script>' }));
  assert.equal(script.includes('<script>'), false);
  const inboxHtml = renderInbox({ total: 0, items: [] });
  const controlsHtml = renderControls({ enabled: 0, disabled: 0, switches: [] });
  assert.equal(inboxHtml.includes('data-skill-age-days'), false);
  assert.equal(controlsHtml.includes('data-skill-age-days'), false);
  assert.ok(inboxHtml.includes('data-workbench="inbox"') && controlsHtml.includes('data-workbench="controls"'));
});
