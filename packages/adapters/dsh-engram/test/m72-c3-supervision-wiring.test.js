// M7.2c3 host runtime wiring reuse tests (no LLM, no duplicate host wiring).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { SERVER_TOOL_NAMES } from 'engram-server-adapter';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c3-host-'));
  const runtime = await createEngramRuntime({ dataRoot: dir });
  t.after(async () => { try { await runtime.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const switches = runtime.kernel.ctx.get('featureSwitches');
  return { runtime, switches, services: runtime.services };
}
function candidateWithSupports(b, text, extra = {}) {
  const node = b.services.experiencePack.capture({ text, title: extra.title ?? 'Host lesson', conditions: ['tests'], scope: 'tests' });
  for (const key of ['h1', 'h2']) {
    const source = b.services.governance.addSource({ kind: 'conversation', uri: 'host://' + key + ':' + node.id });
    b.services.experiencePack.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: key, excerpt: 'host support ' + key });
  }
  return node;
}
function refFor(b, query) {
  b.services.indexEngine.rebuild();
  b.services.indexEngine.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: query });
  const found = b.services.disclosureGate.propose(query);
  assert.equal(found.refs.length > 0, true, 'propose returned a reference');
  return found.refs[0];
}

test('runtime reuses existing commandApi/viewApi/serverAdapter services and exposes the additive actions/views', async (t) => {
  const b = await boot(t);
  assert.ok(b.services.commandApi); assert.ok(b.services.viewApi); assert.ok(b.services.serverAdapter);
  assert.equal(typeof b.services.autoProduction.experienceOutcomeObserver.observeOutcome, 'function');
  const actions = b.services.commandApi.listActions();
  assert.equal(actions.length, 24);
  assert.ok(actions.some((entry) => entry.action === 'experience.weaken'));
  assert.ok(actions.some((entry) => entry.action === 'experience.supersede'));
  assert.equal(actions.some((entry) => entry.action === 'experience.approve'), false);
  assert.equal(typeof b.services.viewApi.experienceMetrics, 'function');
  assert.equal(typeof b.services.viewApi.experienceObservations, 'function');
});

test('nothing to click: automatic evidence + outcome auto-activates, recall is observed, real hurt weakens end to end', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  b.switches.setEnabled('experience.telemetry', true);
  b.switches.setEnabled('experience.trial', true);
  const text = 'When wiring host growth loop, always verify evidence and keep observing.';
  const node = candidateWithSupports(b, text);
  const observer = b.services.autoProduction.experienceOutcomeObserver;
  const helped = observer.observeOutcome({ sessionId: 'host-session', epoch: 'epoch-1', lessonId: node.id, outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'tool:help:1', observed: true });
  assert.equal(helped.recorded, true);
  assert.equal(b.services.experiencePack.get(node.id).state, 'active', 'automatic growth activated without any user click');
  const ref = refFor(b, text);
  b.services.indexEngine.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text });
  const card = b.services.disclosureGate.semanticCard({ sessionId: 'host-session', turnId: 'turn-1', contextEpoch: 'epoch-1' });
  assert.equal(card.status, 'ok');
  assert.ok(card.materials.some((material) => material.nodeId === node.id));
  assert.ok(card.refs.includes(ref) || card.refs.length > 0);
  const used = observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'host-session', epoch: 'epoch-1', lessonId: node.id, sourceRef: 'tool:use:1' });
  assert.equal(used.events[0].stage, 'active');
  const hurt = observer.observeOutcome({ sessionId: 'host-session', epoch: 'epoch-1', lessonId: node.id, outcome: 'hurt', evidenceKind: 'tool-result', sourceRef: 'tool:hurt:1', observed: true });
  assert.equal(hurt.recorded, true);
  assert.equal(b.services.experiencePack.get(node.id).state, 'weakened');
  const usage = b.services.experiencePack.lessonUsage({ lessonId: node.id });
  const names = usage.events.map((event) => event.event);
  for (const expected of ['recalled', 'used', 'outcome_observed']) assert.ok(names.includes(expected), expected);
  assert.ok(usage.events.filter((event) => event.event === 'recalled' || event.event === 'used').every((event) => event.stage === 'active'));
});

test('supervision commands work through the existing host commandApi and record trusted actor/reason audit', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const node = candidateWithSupports(b, 'When supervising host lesson, always record audit.');
  b.services.experiencePack.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  const active = b.services.experiencePack.get(node.id);
  assert.equal(active.state, 'active');
  const context = { actor: 'host:operator', reason: 'manual-supervision' };
  const weakened = b.services.commandApi.execute('experience.weaken', { nodeId: active.id, expectedRevision: active.revision }, context);
  assert.equal(weakened.state, 'weakened');
  const rev = b.services.gamGraph.listRevisions(active.id).at(-1);
  assert.equal(rev.actor, 'host:operator'); assert.equal(rev.reason, 'manual-supervision');
  assert.equal(typeof b.services.commandApi.execute, 'function');
});

test('viewApi exposes read-only metrics and trial observations through the existing host service', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.trial', true);
  const cand = b.services.experiencePack.capture({ text: 'When reading host observation view, always stay candidate.', title: 'Host trial', conditions: ['tests'], scope: 'tests' });
  const observations = b.services.viewApi.experienceObservations();
  assert.equal(observations.readOnly, true);
  const item = observations.items.find((entry) => entry.lessonId === cand.id);
  assert.ok(item); assert.equal(item.stage, 'trial'); assert.equal(item.authoritative, false); assert.equal(item.effective, false);
  assert.equal(observations.approvalRequired, false);
  const metrics = b.services.viewApi.getView('experienceMetrics');
  assert.equal(metrics.readOnly, true);
  assert.ok(Array.isArray(metrics.lessons));
  assert.equal(metrics.telemetry.disabled, true, 'telemetry switch remains default off in the host runtime');
  const before = JSON.stringify(b.services.gamGraph.listRevisions(cand.id));
  b.services.viewApi.experienceMetrics({ lessonId: cand.id });
  b.services.viewApi.experienceObservations({ lessonId: cand.id });
  assert.equal(JSON.stringify(b.services.gamGraph.listRevisions(cand.id)), before, 'views never write');
});

test('host engram_feedback delegates to the gate and reaches ExperiencePack lifecycle without new host tools or direct writes', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled('experience.growth', true);
  const text = 'When host feedback hurts, always weaken through pack.';
  const node = candidateWithSupports(b, text);
  b.services.experiencePack.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 'observer' });
  assert.equal(b.services.experiencePack.get(node.id).state, 'active');
  const ref = refFor(b, text);
  const row = b.services.serverAdapter.callTool('engram_feedback', { ref, outcome: 'hurt', note: 'host real correction' });
  assert.equal(row.nodeId, node.id); assert.equal(row.outcome, 'hurt'); assert.equal(row.actor, 'disclosure-gate');
  assert.equal(b.services.experiencePack.get(node.id).state, 'weakened');
  assert.equal(SERVER_TOOL_NAMES.includes('engram_weaken'), false);
  assert.equal(SERVER_TOOL_NAMES.includes('engram_growth'), false);
  assert.equal(typeof b.services.commandApi, 'object');
});
