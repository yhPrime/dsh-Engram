// M7.2c2 distill universality gate tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { experiencePackPlugin, EXPERIENCE_PACK_SERVICE, EXPERIENCE_DISTILL_SOURCE_ROLES, experienceDistillSourceTexts } from '../src/index.js';
import { assessDistillCandidate } from '../src/index.js';

const SOURCE = 'When writing a temp directory test, always close handles before removing it.';
const EXCERPT = 'always close handles before removing it';
function item(overrides = {}, dataOverrides = {}) {
  return {
    kind: 'experience', sourceRef: 'session:s1:event:4', excerpt: EXCERPT,
    data: { text: 'When writing a temp directory test, always close handles before removing it.', title: 'Temp handles', scope: 'tests', conditions: ['windows'], ...dataOverrides },
    ...overrides,
  };
}
function ctx(extra = {}) { return { sourceText: SOURCE, sessionId: 's1', eventId: 'evt-4', ...extra }; }
async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c2-distill-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  return { kernel, dir, pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE), switches: kernel.ctx.get('featureSwitches'), governance: kernel.ctx.get('governance') };
}

test('conditions/boundary, scope and original excerpt pass with explicit boundary', () => {
  const accepted = assessDistillCandidate(item(), ctx());
  assert.equal(accepted.decision, 'accept');
  assert.ok(accepted.reasons.includes('conditions-boundary'));
  assert.deepEqual([...accepted.conditions], ['windows']);
  assert.equal(accepted.data.scope, 'tests');
  assert.deepEqual([...EXPERIENCE_DISTILL_SOURCE_ROLES], ['user', 'tool']);
  const conditionalText = assessDistillCandidate(item({}, { conditions: undefined }), ctx());
  assert.equal(conditionalText.decision, 'accept', 'explicit when-condition in text is a boundary');
});

test('missing conditions/boundary needs evidence while always-only action text is rejected', () => {
  const noBoundary = assessDistillCandidate(item({}, { text: 'Always close handles before removing temporary directories.', conditions: undefined, title: 'No boundary' }), ctx({ sourceText: 'When testing, always close handles before removing it.' }));
  assert.equal(noBoundary.decision, 'needs-evidence');
  assert.ok(noBoundary.reasons.includes('missing-conditions-boundary'));
  const conditions = assessDistillCandidate(item({}, { conditions: [] }), ctx());
  assert.equal(conditions.decision, 'accept', 'when text supplies the conditional boundary');
  const noScope = assessDistillCandidate(item({}, { scope: undefined }), ctx());
  assert.equal(noScope.decision, 'needs-evidence');
  assert.ok(noScope.reasons.includes('missing-scope'));
});

test('assistant/model summaries are rejected and assistant-only batches provide no original source text', () => {
  const assistantRole = assessDistillCandidate(item({}, { title: 'Role' }), ctx({ sourceRole: 'assistant' }));
  assert.equal(assistantRole.decision, 'reject');
  assert.ok(assistantRole.reasons.includes('assistant-summary-not-original'));
  const itemRole = assessDistillCandidate(item({ excerptRole: 'model' }), ctx());
  assert.equal(itemRole.decision, 'reject');
  const batch = { events: [{ type: 'assistant/message', data: { content: [{ type: 'text', text: SOURCE }] } }] };
  const batchOnly = assessDistillCandidate(item({}, { title: 'Batch' }), { batch, sessionId: 's1' });
  assert.equal(batchOnly.decision, 'needs-evidence');
  assert.ok(batchOnly.reasons.includes('no-original-role-source'));
  assert.deepEqual(experienceDistillSourceTexts(batch), []);
});

test('user and tool events are original source texts, while assistant messages are ignored', () => {
  const batch = { events: [
    { type: 'assistant/message', data: { content: [{ type: 'text', text: 'assistant paraphrased summary' }] } },
    { type: 'user/message', data: { content: [{ type: 'text', text: SOURCE }] } },
    { type: 'tool/result', data: { result: 'tool output close handles before removing it' } },
  ] };
  const sourced = experienceDistillSourceTexts(batch);
  assert.equal(sourced.length, 2);
  assert.equal(sourced[0].role, 'user');
  assert.equal(sourced[1].role, 'tool');
  const accepted = assessDistillCandidate(item({}, { title: 'User source' }), { batch, sessionId: 's1' });
  assert.equal(accepted.decision, 'accept');
  const summaryOnly = assessDistillCandidate(item({ excerpt: 'assistant paraphrased summary' }, { text: 'When paraphrasing, always mark summaries.', title: 'Summary only' }), { batch, sessionId: 's1' });
  assert.equal(summaryOnly.decision, 'needs-evidence');
});

test('multiple sourceRefs produce independent source keys and duplicate refs collapse deterministically', () => {
  const multiple = assessDistillCandidate(item({ sourceRefs: ['session:s1:event:4', 'tool:result:9', 'session:s1:event:4'] }), ctx());
  assert.equal(multiple.decision, 'accept');
  assert.equal(multiple.sources.length, 2);
  assert.equal(new Set(multiple.sources.map((source) => source.independenceKey)).size, 2);
  assert.ok(multiple.sources.every((source) => /^source:[0-9a-f]{64}$/.test(source.independenceKey)));
  assert.deepEqual([...multiple.sourceRefs], ['session:s1:event:4', 'tool:result:9']);
  assert.equal(multiple.independenceKey, multiple.sources[0].independenceKey);
  assert.ok(multiple.sources.every((source) => source.excerpt === EXCERPT));
});

test('existing candidates merge only when exact or explicitly targeted near-duplicate; gray band stays evidence-needed', () => {
  const existing = [{ nodeId: 'node-existing', state: 'candidate', text: SOURCE }];
  const merged = assessDistillCandidate(item(), ctx({ existingCandidates: existing }));
  assert.equal(merged.decision, 'merge');
  assert.equal(merged.mergeTargetId, 'node-existing');
  assert.equal(merged.data, null, 'merge never carries capture data for a new node');
  assert.ok(merged.reasons.includes('duplicate-exact-merge'));
  const near = assessDistillCandidate(item(), ctx({ embeddingSimilarity: 0.96, mergeTargetId: 'node-existing' }));
  assert.equal(near.decision, 'merge');
  assert.equal(near.mergeTargetId, 'node-existing');
  const gray = assessDistillCandidate(item(), ctx({ embeddingSimilarity: 0.88, existingCandidates: [{ nodeId: 'node-other', state: 'candidate', text: 'A completely different practice.' }] }));
  assert.equal(gray.decision, 'needs-evidence');
  assert.ok(gray.reasons.includes('gray-band-embedding'));
  const exactWithoutCandidates = assessDistillCandidate(item(), ctx({ existingTexts: [SOURCE] }));
  assert.equal(exactWithoutCandidates.decision, 'reject');
  assert.ok(exactWithoutCandidates.reasons.includes('duplicate-exact'));
});

test('ExperiencePack.assessDistill enriches existing candidates and returns merge for the original candidate', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.distill', true);
  const existing = b.pack.capture({ text: 'When writing a temp directory test, always close handles before removing it.', title: 'Existing', scope: 'tests', conditions: ['windows'] });
  const assessed = b.pack.assessDistill(item(), ctx());
  assert.equal(assessed.decision, 'merge');
  assert.equal(assessed.mergeTargetId, existing.id);
  assert.equal(b.pack.list().length, 1, 'assess is read-only and never creates/rewrites nodes');
  b.switches.setEnabled('experience.distill', false);
  const disabled = b.pack.assessDistill(item(), ctx());
  assert.equal(disabled.decision, 'reject');
  assert.ok(disabled.reasons.includes('feature-disabled'));
});

test('rule/memory/skill shapes route with zero candidate data and legacy 337 input is never mutated', () => {
  for (const [kind, route] of [['rule', 'rule'], ['memory', 'memory'], ['skill', 'skill']]) {
    const routed = assessDistillCandidate({ kind, data: { text: 'Always verify.' } });
    assert.equal(routed.decision, 'route');
    assert.equal(routed.route, route);
    assert.equal(routed.data, null);
  }
  const legacy = Array.from({ length: 337 }, (_, index) => ({ id: 'legacy-' + index, state: 'candidate', data: { text: 'Always close handles before removing temporary directories.', title: 'legacy ' + index, scope: 'tests' } }));
  const before = JSON.stringify(legacy);
  const assessed = legacy.map((node) => assessDistillCandidate({ kind: 'experience', data: node.data }, { sessionId: 'legacy-session' }));
  assert.ok(assessed.every((result) => result.decision === 'needs-evidence' && result.reasons.includes('missing-source-ref')));
  assert.equal(JSON.stringify(legacy), before, 'distill never mutates legacy nodes');
  assert.ok(legacy.every((node) => !('sourceRef' in node) && !('excerpt' in node)));
});
