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
import { DisclosureGateError, DISCLOSURE_GATE_SERVICE, DISCLOSURE_DEFAULTS, disclosureGatePlugin } from '../src/index.js';

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k5-disclosure-'));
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
  await kernel.plugin(embeddingLocalPlugin, config.provider === undefined ? {} : { provider: config.provider }).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(disclosureGatePlugin, { ...config, provider: undefined }).whenReady();
  return {
    kernel, root, writeGate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'),
    graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'),
    embedding: kernel.ctx.get('embeddingLocal'), index: kernel.ctx.get('indexEngine'), disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE),
  };
}
function dErr(code) { return (error) => error instanceof DisclosureGateError && error.code === code; }
function refsOf(proposed) { return Array.isArray(proposed.refs) ? proposed.refs : []; }

function activeMemory(b, textValue, extra = {}) {
  const n = b.memory.capture({ text: textValue, ...extra });
  return b.memory.promote({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' });
}
function activeExperience(b, textValue, extra = {}) {
  const n = b.experience.capture({ text: textValue, ...extra });
  let current = b.writeGate.submit({ kind: 'node.transition', nodeId: n.id, expectedRevision: n.revision, toState: 'verified', actor: 'fixture' });
  current = b.writeGate.submit({ kind: 'node.transition', nodeId: current.id, expectedRevision: current.revision, toState: 'active', actor: 'fixture' });
  return current;
}
function activeSkill(b, draft) {
  const n = b.skill.draft(draft);
  return b.skill.activate({ nodeId: n.id, expectedRevision: n.revision, reviewer: 'fixture' });
}
const SKILL_BODY = 'This skill explains a procedure.\n\n## Procedure\nPROCEDURE-BODY-MUST-APPEAR.\n\n## Optional examples <!-- engram:optional -->\nOPTIONAL-BODY-XYZ.';

test('T0 returns no messages/refs on zero hits and status reports fixed budgets', async (t) => {
  const { disclosure } = await boot(t);
  const empty = disclosure.propose('a query that matches absolutely nothing xyzzyplugh');
  assert.equal(empty.tier, 0); assert.equal(empty.injected, false);
  assert.deepEqual(empty.messages, []); assert.deepEqual(empty.refs, []);
  assert.equal('systemPrompt' in empty, false);
  const status = disclosure.status();
  assert.equal(status.enabled, true);
  assert.equal(status.ttlMs, DISCLOSURE_DEFAULTS.ttlMs);
  assert.equal(status.t1MaxRefs, DISCLOSURE_DEFAULTS.t1MaxRefs);
  assert.equal(status.t1MaxChars, DISCLOSURE_DEFAULTS.t1MaxChars);
  assert.equal(status.t3MaxChars, DISCLOSURE_DEFAULTS.t3MaxChars);
});

test('T1 sends one plain source message with only tokens and no title/text/score/type', async (t) => {
  const b = await boot(t);
  const node = activeMemory(b, 'zanzibar protocol details in memory', { title: 'Secret Manual Title', theme: 'ops', tags: ['secret-tag'] });
  b.index.rebuild();
  const result = b.disclosure.propose('zanzibar protocol details in memory');
  assert.equal(result.tier, 1); assert.equal(result.injected, true);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].role, 'user'); assert.equal(result.messages[0].channel, 'source');
  const body = result.messages[0].content;
  for (const forbidden of ['Secret Manual Title', 'zanzibar protocol details', 'secret-tag', 'memory.fact', 'semantic', 'score']) assert.equal(body.includes(forbidden), false, forbidden);
  assert.equal(body.includes(node.id), false);
  assert.equal(result.refs.length, 1);
  assert.ok(body.includes(result.refs[0]));
  assert.equal(Object.keys(result).sort().join(','), 'injected,messages,refs,tier');
  const opened = b.disclosure.open({ ref: result.refs[0] });
  assert.equal(opened.tier, 2);
  assert.equal(opened.metadata.theme, 'ops');
  assert.equal('text' in opened.metadata, false);
  assert.equal(opened.metadata.title, 'zanzibar protocol details in memory');
  assert.equal(opened.metadata.summary, 'zanzibar protocol details in memory');
});

test('T1 enforces max refs and char budget; too small budget becomes T0', async (t) => {
  const b = await boot(t, { t1MaxRefs: 2 });
  activeMemory(b, 'sharedkeywordone sharedkeywordtwo sharedkeywordthree');
  activeMemory(b, 'sharedkeywordone sharedkeywordtwo sharedkeywordthree again');
  activeMemory(b, 'sharedkeywordone sharedkeywordtwo sharedkeywordthree third');
  b.index.rebuild();
  const limited = b.disclosure.propose('sharedkeywordone sharedkeywordtwo sharedkeywordthree');
  assert.equal(limited.tier, 1);
  assert.equal(limited.refs.length, 2);
  assert.equal(limited.messages.length, 1);

  const tiny = await boot(t, { t1MaxChars: 80 });
  activeMemory(tiny, 'smallbudget token match phrase');
  tiny.index.rebuild();
  const blocked = tiny.disclosure.propose('smallbudget token match phrase');
  assert.equal(blocked.tier, 0); assert.equal(blocked.injected, false);
  assert.deepEqual(blocked.messages, []); assert.deepEqual(blocked.refs, []);
});

test('T2 open exposes only type-specific metadata: memory theme/count/title/summary, experience conditions/tags, skill name/description/headings/paths', async (t) => {
  const b = await boot(t);
  const m1 = activeMemory(b, 'memonlyzebra alpha body secret', { title: 'Memory Secret Title', theme: 'ops' });
  activeMemory(b, 'memonlyzebra beta body secret', { title: 'Memory Secret Title 2', theme: 'ops' });
  const exp = activeExperience(b, 'exponlyquartz conditional body secret', { title: 'Experience Secret Title', conditions: ['windows', 'node'], tags: ['debug'] });
  const sk = activeSkill(b, { name: 'Skillonzanzibar', description: 'A one sentence description.', whenToUse: 'for tests', tags: ['skills'], body: SKILL_BODY, scripts: [{ path: 'scripts/check.mjs', content: 'SCRIPT-SECRET-CONTENT' }] });
  b.index.rebuild();
  const mref = refsOf(b.disclosure.propose({ query: 'memonlyzebra beta body secret', limit: 1 }))[0];
  const m2 = b.disclosure.open({ ref: mref });
  assert.equal(m2.tier, 2); assert.equal(m2.kind, 'memory');
  assert.deepEqual(Object.keys(m2.metadata).sort(), ['count', 'kind', 'summary', 'theme', 'title']);
  assert.equal(m2.metadata.kind, 'memory'); assert.equal(m2.metadata.theme, 'ops'); assert.equal(m2.metadata.count, 2);
  assert.equal(['memonlyzebra alpha body secret', 'memonlyzebra beta body secret'].includes(m2.metadata.title), true);
  assert.equal(m2.metadata.summary, m2.metadata.title);
  assert.equal(JSON.stringify(m2).includes('Memory Secret Title'), false, 'stored title is not the T2 title source');
  const eref = refsOf(b.disclosure.propose({ query: 'exponlyquartz conditional body secret', limit: 1 }))[0];
  const e2 = b.disclosure.open({ ref: eref });
  assert.equal(e2.kind, 'experience');
  assert.deepEqual(e2.metadata.conditions, ['windows', 'node']);
  assert.deepEqual(e2.metadata.tags, ['debug']);
  assert.equal(JSON.stringify(e2).includes('exponlyquartz'), false);
  const sref = refsOf(b.disclosure.propose({ query: 'Skillonzanzibar procedure', limit: 1 }))[0];
  const s2 = b.disclosure.open({ ref: sref });
  assert.equal(s2.kind, 'skill'); assert.equal(s2.metadata.name, 'Skillonzanzibar');
  assert.equal(s2.metadata.description, 'A one sentence description.');
  assert.deepEqual(s2.metadata.resources.map((item) => item.path), ['scripts/check.mjs']);
  const procedure = s2.metadata.sections.find((section) => section.title === 'Procedure');
  const optional = s2.metadata.sections.find((section) => section.title === 'Optional examples');
  assert.ok(procedure && procedure.required === true);
  assert.ok(optional && optional.required === false);
  assert.equal(JSON.stringify(s2.metadata).includes('PROCEDURE-BODY-MUST-APPEAR'), false);
  assert.equal(JSON.stringify(s2.metadata).includes('OPTIONAL-BODY-XYZ'), false);
  assert.equal(s2.metadata.sections.some((section) => section.title.includes('engram:optional')), false);
});

test('find is explicit T2 metadata search and paused search returns no results', async (t) => {
  const b = await boot(t);
  activeMemory(b, 'findexplicit keyword body', { title: 'Find Title', theme: 'findtheme' });
  b.index.rebuild();
  const found = b.disclosure.find({ intent: 'findexplicit keyword body', limit: 1 });
  assert.equal(found.tier, 2); assert.equal(found.status, 'ok');
  assert.equal(found.results.length, 1);
  assert.equal(found.results[0].kind, 'memory'); assert.equal(found.results[0].metadata.theme, 'findtheme');
  assert.equal(found.results[0].metadata.title, 'findexplicit keyword body');
  assert.equal(found.results[0].metadata.summary, 'findexplicit keyword body');
  assert.equal(JSON.stringify(found).includes('Find Title'), false, 'stored title is not returned at T2');
  b.switches.setEnabled('retrieval.embedding', false);
  const paused = b.disclosure.find('findexplicit keyword body');
  assert.equal(paused.status, 'paused'); assert.deepEqual(paused.results, []);
  const proposed = b.disclosure.propose('findexplicit keyword body');
  assert.equal(proposed.tier, 0); assert.equal(proposed.injected, false); assert.deepEqual(proposed.messages, []);
  assert.equal(proposed.status, 'paused');
  b.switches.setEnabled('retrieval.embedding', true);
});

test('short-lived references expire, reject tampering, and are revoked immediately by state or pack switch changes', async (t) => {
  const clock = { value: 1_800_000_000_000 };
  const b = await boot(t, { now: () => clock.value, ttlMs: 1000, secret: 'unit-secret' });
  const node = activeMemory(b, 'reflifetime keyword body', { title: 'Ref TTL', theme: 'ttl' });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose('reflifetime keyword body'))[0];
  assert.equal(b.disclosure.open({ ref: token }).tier, 2);
  clock.value += 1000;
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_REF_EXPIRED'));
  clock.value -= 1000;
  const parts = token.split('.');
  parts[1] = (parts[1][0] === 'A' ? 'B' : 'A') + parts[1].slice(1);
  assert.throws(() => b.disclosure.open(parts.join('.')), dErr('DISCLOSURE_REF_INVALID'));
  assert.throws(() => b.disclosure.open('not-a-ref'), dErr('DISCLOSURE_REF_INVALID'));
  const fresh = refsOf(b.disclosure.propose('reflifetime keyword body'))[0];
  const retired = b.memory.retire({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(retired.state, 'retired');
  assert.throws(() => b.disclosure.open({ ref: fresh }), dErr('DISCLOSURE_REF_REVOKED'));
  const second = activeMemory(b, 'refswitch keyword body', { title: 'Switch', theme: 'switch' });
  b.index.rebuild();
  const swRef = refsOf(b.disclosure.propose('refswitch keyword body'))[0];
  b.switches.setEnabled('memory.pack', false);
  assert.throws(() => b.disclosure.open({ ref: swRef }), dErr('DISCLOSURE_REF_REVOKED'));
  b.switches.setEnabled('memory.pack', true);
  b.switches.setEnabled('retrieval.disclosure', false);
  assert.throws(() => b.disclosure.open({ ref: swRef }), dErr('DISCLOSURE_FEATURE_DISABLED'));
  assert.throws(() => b.disclosure.propose('refswitch keyword body'), dErr('DISCLOSURE_FEATURE_DISABLED'));
  b.switches.setEnabled('retrieval.disclosure', true);
  void second;
});

test('T3 read returns full memory/experience bodies only after explicit read and applies budget as whole rejection', async (t) => {
  const b = await boot(t, { t3MaxChars: 80 });
  const mem = activeMemory(b, 'T3 memory body content for read test', { title: 'Readable memory' });
  const exp = activeExperience(b, 'T3 experience body content for read test', { title: 'Readable experience' });
  b.index.rebuild();
  const mref = refsOf(b.disclosure.propose({ query: 'T3 memory body content for read test', limit: 1 }))[0];
  assert.equal(b.disclosure.read({ ref: mref, full: true }).content, 'T3 memory body content for read test');
  assert.equal(b.disclosure.read({ ref: mref, sections: ['body'] }).content, 'T3 memory body content for read test');
  assert.throws(() => b.disclosure.read({ ref: mref }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.read({ ref: mref, sections: ['nope'] }), dErr('DISCLOSURE_SECTION_UNKNOWN'));
  const eref = refsOf(b.disclosure.propose({ query: 'T3 experience body content for read test', limit: 1 }))[0];
  const er = b.disclosure.read({ ref: eref, full: true });
  assert.equal(er.content, 'T3 experience body content for read test');
  assert.equal(er.tier, 3);
  const long = await boot(t, { t3MaxChars: 20 });
  activeMemory(long, 'this body is definitely too long for twenty budget units');
  long.index.rebuild();
  const lref = refsOf(long.disclosure.propose({ query: 'this body is definitely too long for twenty budget units', limit: 1 }))[0];
  assert.throws(() => long.disclosure.read({ ref: lref, full: true }), dErr('DISCLOSURE_BUDGET_EXCEEDED'));
  const open = long.disclosure.open({ ref: lref });
  assert.equal(open.metadata.theme, null);
});

test('T3 skill supports full, sections, required auto-inclusion, optional marker, explicit files and content-change detection', async (t) => {
  const b = await boot(t, { t3MaxChars: 1000 });
  const sk = activeSkill(b, { name: 'Skillreadable', description: 'Skill for read tests.', tags: ['skills'], body: SKILL_BODY, scripts: [{ path: 'scripts/check.mjs', content: 'SCRIPT-SECRET-CONTENT' }] });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose({ query: 'Skillreadable procedure', limit: 1 }))[0];
  const meta = b.disclosure.open({ ref: token }).metadata;
  const optional = meta.sections.find((section) => section.title === 'Optional examples');
  const full = b.disclosure.read({ ref: token, full: true });
  assert.equal(full.tier, 3);
  assert.ok(full.content.includes('PROCEDURE-BODY-MUST-APPEAR'));
  assert.ok(full.content.includes('OPTIONAL-BODY-XYZ'));
  assert.equal(full.content.startsWith('---'), false);
  const selected = b.disclosure.read({ ref: token, sections: [optional.id] });
  assert.ok(selected.content.includes('PROCEDURE-BODY-MUST-APPEAR'), 'required section auto-included');
  assert.ok(selected.content.includes('OPTIONAL-BODY-XYZ'));
  assert.ok(selected.sections.length >= 2);
  assert.throws(() => b.disclosure.read({ ref: token, sections: ['missing-section'] }), dErr('DISCLOSURE_SECTION_UNKNOWN'));
  assert.throws(() => b.disclosure.read({ ref: token, full: true, sections: [] }), dErr('DISCLOSURE_INVALID'));
  const script = b.disclosure.read({ ref: token, file: 'scripts/check.mjs' });
  assert.equal(script.content, 'SCRIPT-SECRET-CONTENT');
  assert.equal(script.size, Buffer.byteLength('SCRIPT-SECRET-CONTENT'));
  assert.throws(() => b.disclosure.read({ ref: token, file: 'scripts/nope.mjs' }), dErr('DISCLOSURE_FILE_NOT_FOUND'));
  fs.appendFileSync(path.join(b.root, 'content', 'skills', sk.id, sk.data.revHash, 'SKILL.md'), '\nchanged');
  assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_CONTENT_CHANGED'));
});

test('T3 skill budget rejection also happens before content is returned; small budget still allows T2 open', async (t) => {
  const b = await boot(t, { t3MaxChars: 30 });
  const sk = activeSkill(b, { name: 'Skillbudget', description: 'Budget skill.', body: SKILL_BODY });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose({ query: 'Skillbudget procedure', limit: 1 }))[0];
  assert.equal(b.disclosure.open({ ref: token }).metadata.name, 'Skillbudget');
  let error;
  try { b.disclosure.read({ ref: token, full: true }); } catch (e) { error = e; }
  assert.ok(error && error.code === 'DISCLOSURE_BUDGET_EXCEEDED');
  assert.equal('content' in error, false);
  void sk;
});

test('feedback uses a valid reference and enters governance without changing node state', async (t) => {
  const b = await boot(t);
  const node = activeMemory(b, 'feedback keyword body', { title: 'Feedback', theme: 'fb' });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose('feedback keyword body'))[0];
  b.disclosure.read({ ref: token, full: true });
  const feedback = b.disclosure.feedback({ ref: token, outcome: 'helped', note: 'read and useful', actor: 'tester' });
  assert.equal(feedback.outcome, 'helped');
  const rows = b.governance.listFeedback({ nodeId: node.id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].note, 'read and useful');
  assert.equal(b.memory.get(node.id).state, 'active');
  assert.equal(b.memory.get(node.id).revision, node.revision);
  assert.throws(() => b.disclosure.feedback({ ref: 'bad', outcome: 'helped' }), dErr('DISCLOSURE_REF_INVALID'));
});

test('memory and experience T2 metadata hide body; invalid references are rejected for wrong node type/state', async (t) => {
  const b = await boot(t);
  const exp = activeExperience(b, 'metaexponly secret body', { title: 'Exp Meta', conditions: ['ci'] });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose({ query: 'metaexponly secret body', limit: 1 }))[0];
  const opened = b.disclosure.open({ ref: token });
  assert.equal(opened.kind, 'experience');
  assert.deepEqual(opened.metadata, { kind: 'experience', conditions: ['ci'], tags: [] });
  const w = b.writeGate.submit({ kind: 'node.transition', nodeId: exp.id, expectedRevision: exp.revision, toState: 'stale', actor: 'fixture' });
  assert.equal(w.state, 'stale');
  assert.throws(() => b.disclosure.open({ ref: token }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.throws(() => b.disclosure.read({ ref: token, full: true }), dErr('DISCLOSURE_REF_REVOKED'));
});

test('fenced code headings are not sections and cannot hide required content', async (t) => {
  const b = await boot(t);
  await activeSkill(b, { name: 'Fencedheading', description: 'Fence parsing test.', body: '## Setup\nBefore.\n```bash\n## fake <!-- engram:optional -->\necho KEEP_ME_IN_REQUIRED\n```\nTAIL-OF-SETUP\n' });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose({ query: 'Fencedheading fence parsing', limit: 1 }))[0];
  const meta = b.disclosure.open({ ref: token }).metadata;
  assert.equal(meta.sections.some((section) => section.title.includes('fake')), false);
  const setup = meta.sections.find((section) => section.title === 'Setup');
  assert.ok(setup && setup.required === true);
  const selected = b.disclosure.read({ ref: token, sections: [setup.id] });
  assert.ok(selected.content.includes('KEEP_ME_IN_REQUIRED'));
  assert.ok(selected.content.includes('TAIL-OF-SETUP'));
});

test('retrieval.index disabled yields paused T0/find results rather than throwing; invalid options still validate', async (t) => {
  const b = await boot(t);
  activeMemory(b, 'indexswitch keyword body');
  b.index.rebuild();
  const proposal = b.disclosure.propose('indexswitch keyword body');
  assert.equal(proposal.tier, 1);
  assert.throws(() => b.disclosure.propose({ query: 'indexswitch keyword body', limit: '1' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => b.disclosure.propose({ query: 'indexswitch keyword body', limit: 0 }), dErr('DISCLOSURE_INVALID'));
  b.switches.setEnabled('retrieval.index', false);
  const paused = b.disclosure.propose('indexswitch keyword body');
  assert.equal(paused.tier, 0); assert.equal(paused.status, 'paused'); assert.equal(paused.code, 'INDEX_FEATURE_DISABLED');
  assert.deepEqual(paused.messages, []); assert.deepEqual(paused.refs, []);
  const found = b.disclosure.find('indexswitch keyword body');
  assert.equal(found.status, 'paused'); assert.equal(found.code, 'INDEX_FEATURE_DISABLED'); assert.deepEqual(found.results, []);
  b.switches.setEnabled('retrieval.index', true);
});

test('feedback rechecks reference liveness and revoked state now rejects', async (t) => {
  const b = await boot(t);
  const node = activeMemory(b, 'feedbacklive keyword body', { theme: 'fb' });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose('feedbacklive keyword body'))[0];
  b.memory.retire({ nodeId: node.id, expectedRevision: node.revision });
  assert.throws(() => b.disclosure.feedback({ ref: token, outcome: 'helped' }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 0);
});

test('fenced code closing follows fence char and length, so fake headings stay hidden', async (t) => {
  const b = await boot(t);
  await activeSkill(b, { name: 'Fencelength', description: 'Fence length test.', body: '## Setup\n````\n```\n## spoof <!-- engram:optional -->\nHARD-INSIDE-CODE\n````\n\n## After\nAFTER-BODY\n' });
  b.index.rebuild();
  const token = refsOf(b.disclosure.propose({ query: 'Fencelength fence length', limit: 1 }))[0];
  const meta = b.disclosure.open({ ref: token }).metadata;
  assert.equal(meta.sections.some((section) => section.title.includes('spoof')), false);
  assert.deepEqual(meta.sections.map((section) => section.title), ['Setup', 'After']);
  const setup = meta.sections.find((section) => section.title === 'Setup');
  const selected = b.disclosure.read({ ref: token, sections: [setup.id] });
  assert.ok(selected.content.includes('HARD-INSIDE-CODE'));
});

test('find covers candidate material by default with state metadata; open is tier-2 only and read never leaks candidate bodies; draft/retired stay hidden', async (t) => {
  const b = await boot(t);
  const candidate = b.memory.capture({ text: 'candidatetoken zebracandidate', title: 'Candidate Title', theme: 'cand' });
  const active = activeMemory(b, 'activetoken giraffeactive', { title: 'Active Title', theme: 'cand' });
  const retired = activeMemory(b, 'retiredtoken okapiretired');
  b.memory.retire({ nodeId: retired.id, expectedRevision: retired.revision });
  b.graph.createNode({ id: 'draft-find-1', typeId: 'memory.fact', schemaVersion: 1, state: 'draft', data: { text: 'drafttoken quokkadraft' } });
  b.graph.createNode({ id: 'rejected-find-1', typeId: 'memory.fact', schemaVersion: 1, state: 'rejected', data: { text: 'rejectedtoken wombatrejected' } });
  b.index.rebuild();

  const foundCandidate = b.disclosure.find({ intent: 'candidatetoken zebracandidate', limit: 5 });
  assert.equal(foundCandidate.status, 'ok');
  const candidateItem = foundCandidate.results.find((item) => item.state === 'candidate');
  assert.ok(candidateItem, 'candidate fixture is returned by find');
  assert.equal(candidateItem.kind, 'memory');
  assert.equal(candidateItem.metadata.title, 'candidatetoken zebracandidate');
  assert.equal(JSON.stringify(candidateItem).includes(candidate.id), false);
  const opened = b.disclosure.open({ ref: candidateItem.ref });
  assert.equal(opened.tier, 2);
  assert.equal(opened.state, 'candidate');
  assert.equal(opened.metadata.title, 'candidatetoken zebracandidate');
  assert.equal('text' in opened.metadata, false);
  assert.throws(() => b.disclosure.read({ ref: candidateItem.ref, full: true }), dErr('DISCLOSURE_REF_REVOKED'), 'candidate read keeps the existing no-body behaviour');
  assert.throws(() => b.disclosure.feedback({ ref: candidateItem.ref, outcome: 'helped' }), dErr('DISCLOSURE_REF_REVOKED'));
  assert.equal(b.memory.get(candidate.id).state, 'candidate', 'find/open never activate a candidate');

  const foundActive = b.disclosure.find({ intent: 'activetoken giraffeactive', limit: 5 });
  const activeItem = foundActive.results.find((item) => item.state === 'active');
  assert.ok(activeItem, 'active fixture is tagged with state active');
  assert.equal(activeItem.metadata.title, 'activetoken giraffeactive');
  for (const query of ['drafttoken quokkadraft', 'retiredtoken okapiretired', 'rejectedtoken wombatrejected']) {
    const found = b.disclosure.find({ intent: query, limit: 5 });
    assert.equal(found.status, 'ok');
    assert.equal(found.results.length, 0, 'draft/retired/rejected never default-expose: ' + query);
  }
  assert.equal(b.disclosure.find({ intent: 'retiredtoken okapiretired', states: ['retired'] }).results.length, 0, 'explicit states still stop at the gate');
  assert.equal(b.disclosure.find({ intent: 'drafttoken quokkadraft', states: ['draft'] }).results.length, 0);
  assert.equal(b.disclosure.propose('candidatetoken zebracandidate').tier, 0, 'T1 injection remains active-only');
});
