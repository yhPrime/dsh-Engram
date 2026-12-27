// M7.2c1 sleep experience distill producer tests.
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c1-sleep-'));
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
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(sleepRuntimePlugin, config).whenReady();
  return { kernel, governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), store: kernel.ctx.get('sqliteStore'), sleep: kernel.ctx.get(SLEEP_RUNTIME_SERVICE) };
}
function batch(id, cursor, events = []) { return { id, cursor, completed: true, sessionId: 'sess-' + id, events }; }
function event(text) { return { type: 'user/message', data: { content: [{ type: 'text', text }] } }; }
function makeSource(batches) { return { async listCompleted({ after, limit }) { return batches.filter((b) => after === null || after === undefined || b.cursor > after).slice(0, limit); } }; }
function makeExtractor(items) { return { async extract() { return { items, model: 'fake-local-model' }; } }; }
const PRACTICE = 'When writing a temp directory test, always close handles before removing it.';
const EXCERPT = 'always close handles before removing it';
function expItem(overrides = {}) {
  return {
    kind: 'experience', sourceRef: 'sess-b1:event:1', excerpt: EXCERPT,
    data: { text: PRACTICE, title: 'Temp handles', scope: 'tests', conditions: ['windows'] },
    ...overrides,
  };
}

test('distill switch defaults false and leaves the old generic capture path and legacy 337 behavior unchanged', async (t) => {
  const s = makeSource([batch('b1', 'c1', [event(PRACTICE)])]);
  const e = makeExtractor([expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  assert.equal(b.switches.isEnabled('experience.distill'), false);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded');
  assert.equal(out.items.created, 1);
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM engram_sleep_admission_reports').n, 0, 'no distill admission report when off');
  const nodes = b.graph.listNodes({ typeId: 'experience.lesson' });
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].state, 'candidate');
  assert.equal(b.governance.listEvidence({ nodeId: nodes[0].id }).length, 0, 'no automatic evidence when distill is off');
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM governance_sources').n, 0);
});

test('accept captures the candidate and attaches independent evidence with the original source and excerpt', async (t) => {
  const s = makeSource([batch('b1', 'c1', [event(PRACTICE)])]);
  const e = makeExtractor([expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 1);
  const admitted = b.store.get('SELECT status, node_id FROM engram_sleep_items');
  assert.equal(admitted.status, 'created');
  assert.ok(admitted.node_id);
  const nodes = b.graph.listNodes({ typeId: 'experience.lesson' });
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].state, 'candidate');
  assert.equal(nodes[0].data.scope, 'tests');
  const evidence = b.governance.listEvidence({ nodeId: nodes[0].id });
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].stance, 'supports');
  assert.equal(evidence[0].excerpt, EXCERPT);
  assert.equal(evidence[0].actor, 'sleep-runtime');
  assert.ok(typeof evidence[0].independenceKey === 'string' && evidence[0].independenceKey.length > 0);
  const sources = b.governance.listSources({});
  assert.equal(sources.length, 1);
  assert.equal(sources[0].kind, 'conversation');
  assert.ok(sources[0].id.startsWith('experience-source:'));
});

test('needs-evidence, reject and routed shapes write reports and reasons but zero nodes', async (t) => {
  const paraphrase = expItem({ excerpt: 'a model paraphrase not present in source' });
  const eventLog = expItem({ excerpt: '用户：帮我修一下', data: { text: '用户：帮我修一下', title: 'Event log', scope: 'chat' } });
  const routed = expItem({ kind: 'experience', data: { kind: 'memory', text: PRACTICE, scope: 'tests' }, sourceRef: 'sess-b1:event:2' });
  const text = '用户：帮我修一下\n' + PRACTICE;
  const s = makeSource([batch('b1', 'c1', [event(text)])]);
  const e = makeExtractor([paraphrase, eventLog, routed]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 0);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 0);
  const reports = b.store.all('SELECT item_index, decision, reasons_json, policy_version FROM engram_sleep_admission_reports ORDER BY item_index');
  assert.equal(reports.length, 3);
  assert.equal(reports[0].decision, 'needs-evidence');
  assert.ok(reports[0].reasons_json.includes('excerpt-not-in-source'));
  assert.equal(reports[1].decision, 'reject');
  assert.ok(reports[1].reasons_json.includes('event-log-not-practice') || reports[1].reasons_json.includes('not-transferable-practice'));
  assert.equal(reports[2].decision, 'route');
  assert.ok(reports[2].reasons_json.includes('routed-to-memory'));
  for (const report of reports) assert.equal(report.policy_version, 'experience-distill-v1');
  assert.equal(b.governance.listEvidence({}).length, 0);
});

test('only a real observed outcome with a source is recorded as feedback; claimed outcome is ignored', async (t) => {
  const s = makeSource([batch('b1', 'c1', [event(PRACTICE)])]);
  const claimed = expItem({ data: { text: 'When reviewing A, always close handles first.', title: 'Claimed', scope: 'tests' }, sourceRef: 'sess-b1:event:1', observedOutcome: 'helped' });
  const real = expItem({ data: { text: 'When reviewing B, always close handles second.', title: 'Real', scope: 'tests' }, sourceRef: 'sess-b1:event:1', observedOutcome: 'helped', outcomeObserved: true, outcomeSourceRef: 'tool:result:9' });
  const e = makeExtractor([claimed, real]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 2);
  const nodes = b.graph.listNodes({ typeId: 'experience.lesson' });
  assert.equal(nodes.length, 2);
  const claimedNode = nodes.find((node) => node.data.title === 'Claimed');
  const realNode = nodes.find((node) => node.data.title === 'Real');
  assert.equal(b.governance.listFeedback({ nodeId: claimedNode.id }).length, 0, 'claimed outcome is not evidence');
  const feedback = b.governance.listFeedback({ nodeId: realNode.id });
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].outcome, 'helped');
  assert.equal(feedback[0].actor, 'sleep-runtime');
});

test('duplicate accepted items reuse one node and routed items stay zero-node on repeated runs', async (t) => {
  const s = makeSource([batch('b1', 'c1', [event(PRACTICE)]), batch('b2', 'c2', [event(PRACTICE)])]);
  const e = makeExtractor([expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const first = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(first.items.created, 1);
  const second = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(second.items.duplicates, 1);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 1);
  assert.equal(b.governance.listEvidence({}).length, 1, 'duplicate does not attach a second evidence row');
  const routedItem = expItem({ data: { kind: 'rule', text: 'Always verify.', scope: 'tests' }, dedupeKey: 'routed-rule-1' });
  e.extract = async () => ({ items: [routedItem, routedItem], model: 'fake-local-model' });
  s.listCompleted = async () => [{ ...batch('b3', 'c3', [event('Always verify.')]) }];
  const third = await b.sleep.run({ trigger: 'manual' });
  assert.equal(third.items.created, 0);
  assert.equal(third.admission.admitted, 0);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 1);
});

test('memory and skill items keep their old capture and admission behavior while experience is distilled', async (t) => {
  const memoryItem = { kind: 'memory', data: { text: 'sleep memory alpha about handles', title: 'Sleep Memory', theme: 'sleep' } };
  const skillItem = { kind: 'skill', data: { name: 'Sleep Skill', description: 'Skill checklist from sleep for reviewing extracted candidates', whenToUse: 'Review candidates', body: 'Body markdown' } };
  const s = makeSource([batch('b1', 'c1', [event(PRACTICE)])]);
  const e = makeExtractor([memoryItem, skillItem, expItem()]);
  const b = await boot(t, { source: s, extractor: e });
  b.switches.setEnabled('experience.distill', true);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 2, 'memory and experience created; skill admission stays disabled');
  assert.equal(out.admission.disabled, 1);
  assert.equal(b.graph.listNodes({ typeId: 'memory.fact' }).length, 1);
  assert.equal(b.graph.listNodes({ typeId: 'memory.fact' })[0].state, 'candidate');
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' }).length, 1);
  assert.equal(b.graph.listNodes({ typeId: 'experience.lesson' })[0].state, 'candidate');
  assert.equal(b.skill.list().length, 0);
  assert.equal(b.governance.listEvidence({}).length, 1);
});
