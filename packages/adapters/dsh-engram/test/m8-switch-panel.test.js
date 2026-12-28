// plan: m8-P1 switch panel metadata. Every registered switch ships a Chinese title
// and a 1-3 level Chinese group path; the hub snapshot preserves both verbatim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FeatureSwitchManifest } from 'engram-kernel';
import { FeatureSwitchHub } from 'engram-feature-switch-hub';
import { MEMORY_SWITCHES } from 'engram-memory-pack';
import { EXPERIENCE_SWITCHES } from 'engram-experience-pack';
import { RULE_SWITCHES } from 'engram-rule-pack';
import { SKILL_SWITCHES } from 'engram-skill-pack';
import { GRAPH_ORGANIZE_SWITCHES } from 'engram-graph-organize';
import { AUTO_PRODUCTION_SWITCHES, AUTO_PRODUCTION_CAPTURE_SWITCHES } from 'engram-auto-production';
import { SLEEP_SWITCHES } from 'engram-sleep-runtime';
import { BACKGROUND_JOBS_SWITCHES } from 'engram-background-jobs';
import { EMBEDDING_SWITCHES } from 'engram-embedding-local';
import { INDEX_SWITCHES } from 'engram-index-engine';
import { DISCLOSURE_SWITCHES } from 'engram-disclosure-gate';
import { UI_SWITCHES } from 'engram-ui-shell';
import { GOVERNANCE_SWITCHES } from 'engram-governance';

const ALL_SWITCHES = [
  ...MEMORY_SWITCHES, ...EXPERIENCE_SWITCHES, ...RULE_SWITCHES, ...SKILL_SWITCHES,
  ...GRAPH_ORGANIZE_SWITCHES, ...AUTO_PRODUCTION_SWITCHES, ...AUTO_PRODUCTION_CAPTURE_SWITCHES,
  ...SLEEP_SWITCHES, ...BACKGROUND_JOBS_SWITCHES, ...EMBEDDING_SWITCHES, ...INDEX_SWITCHES,
  ...DISCLOSURE_SWITCHES, ...UI_SWITCHES, ...GOVERNANCE_SWITCHES,
];
const NON_ASCII = /[^\x00-\x7f]/;

test('all 63 registered switches have Chinese titles and 1-3 level Chinese group paths', () => {
  assert.equal(ALL_SWITCHES.length, 63);
  assert.equal(new Set(ALL_SWITCHES.map((sw) => sw.id)).size, 63, 'switch ids are unique');
  for (const sw of ALL_SWITCHES) {
    assert.equal(typeof sw.title, 'string', sw.id + ' title type');
    assert.ok(NON_ASCII.test(sw.title), sw.id + ' title must be Chinese/non-ASCII: ' + sw.title);
    assert.ok(!/[\u0000-\u001f]/.test(sw.title), sw.id + ' title is single-line');
    assert.equal(typeof sw.group, 'string', sw.id + ' group is required');
    const parts = sw.group.split('/');
    assert.ok(parts.length >= 1 && parts.length <= 3, sw.id + ' group depth ' + parts.length);
    for (const part of parts) {
      assert.ok(part.length > 0, sw.id + ' group has no empty segment');
      assert.ok(NON_ASCII.test(part) && !/[A-Za-z]/.test(part), sw.id + ' group segment must be Chinese: ' + part);
    }
    assert.equal(parts.join('/'), sw.group, sw.id + ' group uses canonical slash separators');
  }
  const byTop = {};
  for (const sw of ALL_SWITCHES) { const top = sw.group.split('/')[0]; byTop[top] = (byTop[top] ?? 0) + 1; }
  assert.deepEqual(byTop, { 知识处理: 36, 采集: 5, 检索与披露: 4, 运行支撑: 1, 界面与星图: 17 });
  assert.deepEqual(ALL_SWITCHES.filter((sw) => sw.group.split('/').length === 3).map((sw) => sw.id).sort(),
    ['capture.tool-call', 'capture.tool-result', 'skill.external.fork', 'skill.external.overlay']);
});

test('hub snapshot preserves the exact Chinese title and group of every registered switch', () => {
  const store = { all() { return []; }, get() { return undefined; }, run() { return { changes: 0 }; } };
  const hub = new FeatureSwitchHub({ store, manifest: new FeatureSwitchManifest() });
  for (const sw of ALL_SWITCHES) hub.register(sw);
  const snapshot = hub.snapshot();
  assert.equal(snapshot.length, 63);
  for (const item of snapshot) {
    const source = ALL_SWITCHES.find((sw) => sw.id === item.id); assert.ok(source, item.id);
    assert.equal(item.title, source.title, item.id + ' title is not translated or rewritten by the hub');
    assert.equal(item.group, source.group, item.id + ' group is passed through');
    assert.ok(NON_ASCII.test(item.title));
    assert.equal(item.title, hub.get(item.id).title);
  }
});
