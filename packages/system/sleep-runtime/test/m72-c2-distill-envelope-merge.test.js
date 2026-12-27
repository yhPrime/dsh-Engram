// M7.2c2 sleep distill raw envelope, multi-source evidence and merge tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { skillPackPlugin } from '../../../packs/skill/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { SLEEP_RUNTIME_SERVICE, sleepRuntimePlugin } from '../src/index.js';

async function boot(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c2-sleep-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(sleepRuntimePlugin, config).whenReady();
  return { kernel, governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), store: kernel.ctx.get('sqliteStore'), sleep: kernel.ctx.get(SLEEP_RUNTIME_SERVICE) };
}
function batch(id, cursor, events = []) { return { id, cursor, completed: true, sessionId: 'sess-' + id, events }; }
function userEvent(text) { return { type: 'user/message', data: { content: [{ type: 'text', text }] } }; }
function assistantEvent(text) { return { type: 'assistant/message', data: { content: [{ type: 'text', text }] } }; }
function makeSource(batches) { return { async listCompleted({ after, limit }) { return batches.filter((b) => after === null || after === undefined || b.cursor > after).slice(0, limit); } }; }
function makeExtractor(items) { return { async extract() { return { items, model: 'fake-local-model' }; } }; }
const PRACTICE = 'When writing a temp directory test, always close handles before removing it.';
const EXCERPT = 'always close handles before removing it';
function expItem(overrides = {}, dataOverrides = {}) {
  return {
    kind: 'experience', sourceRef: 'sess-b1:event:1', excerpt: EXCERPT,
    data: { text: PRACTICE, title: 'Temp handles', scope: 'tests', conditions: ['windows'], ...dataOverrides },
    ...overrides,
  };
}

test('assistant-only batches do not provide original role source text and produce zero nodes', async (t) => {
  const s = makeSource([batch('b1', 'c1', [assistantEvent(PRACTICE)])]);
  const e = makeExtractor([expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 0);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 0);
  const report = b.store.get('SELECT decision, reasons_json FROM engram_sleep_admission_reports');
  assert.equal(report.decision, 'needs-evidence');
  assert.ok(report.reasons_json.includes('no-original-role-source'));
  assert.equal(b.governance.listEvidence({}).length, 0);
});

test('accepted multi-sourceRef items attach one independent evidence row per original source', async (t) => {
  const s = makeSource([batch('b1', 'c1', [userEvent(PRACTICE)])]);
  const e = makeExtractor([expItem({ sourceRefs: ['sess-b1:event:1', 'tool:result:9'] })]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 1);
  const nodes = b.graph.listNodes({ typeId: 'experience.lesson' });
  assert.equal(nodes.length, 1);
  const evidence = b.governance.listEvidence({ nodeId: nodes[0].id });
  assert.equal(evidence.length, 2);
  assert.equal(new Set(evidence.map((row) => row.independenceKey)).size, 2);
  assert.ok(evidence.every((row) => row.stance === 'supports' && row.excerpt === EXCERPT && row.actor === 'sleep-runtime'));
  assert.equal(b.governance.listSources({}).length, 2);
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM engram_sleep_admission_reports').n, 0);
});

test('same practice from a different original source merges into the existing candidate without a new node', async (t) => {
  const s = makeSource([batch('b1', 'c1', [userEvent(PRACTICE)]), batch('b2', 'c2', [userEvent(PRACTICE)])]);
  const e = makeExtractor([expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const first = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(first.items.created, 1);
  const nodes = b.graph.listNodes({ typeId: 'experience.lesson' });
  assert.equal(nodes.length, 1);
  const original = nodes[0];
  e.extract = async () => ({ items: [expItem({ sourceRef: 'sess-b2:event:1', title: 'Different title ignored for merge' })], model: 'fake-local-model' });
  const second = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(second.items.created, 0);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 1, 'merge never creates a node');
  const after = b.experience.get(original.id);
  assert.equal(after.state, 'candidate');
  assert.equal(after.revision, original.revision, 'merge does not edit candidate body/revision');
  assert.equal(after.data.text, original.data.text);
  assert.equal(after.data.title, 'Temp handles', 'original title/text stay unchanged');
  const evidence = b.governance.listEvidence({ nodeId: original.id });
  assert.equal(evidence.length, 2, 'new source attaches independent evidence to existing candidate');
  assert.equal(new Set(evidence.map((row) => row.independenceKey)).size, 2);
  const report = b.store.get('SELECT decision, existing_id, reasons_json FROM engram_sleep_admission_reports ORDER BY rowid DESC LIMIT 1');
  assert.equal(report.decision, 'merge');
  assert.equal(report.existing_id, original.id);
  assert.ok(report.reasons_json.includes('merged-evidence-into-existing-candidate'));
});

test('missing original sourceRef or missing excerpt needs evidence with zero nodes and reported reason', async (t) => {
  const s = makeSource([batch('b1', 'c1', [userEvent(PRACTICE)])]);
  const e = makeExtractor([
    expItem({ sourceRef: undefined, title: 'No ref' }),
    expItem({ excerpt: 'model paraphrase not in source', title: 'No true excerpt' }),
  ]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 0);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 0);
  const reports = b.store.all('SELECT item_index, decision, reasons_json FROM engram_sleep_admission_reports ORDER BY item_index');
  assert.equal(reports.length, 2);
  assert.equal(reports[0].decision, 'needs-evidence');
  assert.ok(reports[0].reasons_json.includes('missing-source-ref'));
  assert.equal(reports[1].decision, 'needs-evidence');
  assert.ok(reports[1].reasons_json.includes('excerpt-not-in-source'));
  assert.equal(b.governance.listEvidence({}).length, 0);
});

test('experience.distill off keeps the old capture path with no evidence, source or report writes', async (t) => {
  const s = makeSource([batch('b1', 'c1', [userEvent(PRACTICE)])]);
  const e = makeExtractor([expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  assert.equal(b.switches.isEnabled('experience.distill'), false);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 1);
  const nodes = b.graph.listNodes({ typeId: 'experience.lesson' });
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].state, 'candidate');
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM engram_sleep_admission_reports').n, 0);
  assert.equal(b.governance.listEvidence({}).length, 0);
  assert.equal(b.governance.listSources({}).length, 0);
});

test('routed/rejected/event-log items stay zero-node and never touch the legacy 337 candidates', async (t) => {
  const s = makeSource([batch('b1', 'c1', [userEvent('用户：帮我修一下\n' + PRACTICE)])]);
  const e = makeExtractor([
    expItem({ data: { kind: 'memory', text: 'User prefers dark mode.', title: 'Route', scope: 'tests', conditions: ['x'] } }),
    expItem({ excerpt: '用户：帮我修一下', data: { text: '用户：帮我修一下', title: 'Event log', scope: 'chat', conditions: ['chat'] } }),
  ]);
  const b = await boot(t, { source: s, extractor: e });
  const legacy = b.experience.capture({ text: 'Always close handles for legacy records before cleanup.', title: 'Legacy', scope: 'tests' });
  const before = JSON.stringify(b.experience.get(legacy.id).data);
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 0);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 1);
  const after = b.experience.get(legacy.id);
  assert.equal(after.state, 'candidate');
  assert.equal(after.revision, legacy.revision);
  assert.equal(JSON.stringify(after.data), before);
  assert.equal(b.governance.listEvidence({ nodeId: legacy.id }).length, 0);
  const reports = b.store.all('SELECT item_index, decision, reasons_json FROM engram_sleep_admission_reports ORDER BY item_index');
  assert.equal(reports.length, 2);
  assert.equal(reports[0].decision, 'route');
  assert.ok(reports[0].reasons_json.includes('routed-to-memory'));
  assert.equal(reports[1].decision, 'reject');
  assert.ok(reports[1].reasons_json.includes('event-log-not-practice'));
});
