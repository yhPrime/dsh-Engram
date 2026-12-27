// M7.2a1 adapter wiring: rule.directive@2 is routed to RulePack.assessGate and new captures are @2 drafts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { RULE_TYPE_ID, RULE_SCHEMA_VERSION, RULE_TYPE_DEFINITION, RULE_LEGACY_TYPE_DEFINITION } from 'engram-rule-pack';

function createFarm(t) {
  const roots = []; const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes.reverse()) { try { await runtime.dispose(); } catch { /* best effort */ } }
    for (const root of roots) { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 }); } catch { /* best effort */ } }
  });
  return {
    root(prefix) { const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(root); return root; },
    track(runtime) { runtimes.push(runtime); return runtime; },
  };
}

test('rule.directive@2 is in the adapter rule gate kinds and RulePack emits the rule-gate shape (not NO_THRESHOLD_PROVIDER)', async (t) => {
  const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const match = /const RULE_GATE_KINDS = new Set\(\[([^\]]+)\]\);/.exec(source);
  assert.ok(match, 'the rule gate kinds set exists in the adapter');
  for (const kind of ['rule', 'rule.directive', 'rule.directive@1', 'rule.directive@2']) assert.ok(match[1].includes("'" + kind + "'"), kind);
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m72-a1-route-') }));
  const candidate = { kind: 'rule.directive@2', typeId: RULE_TYPE_ID, operation: 'remember', data: { title: '@2 路由', text: '用户明确要求：所有回答先给结论。' } };
  const verdict = rt.services.rulePack.assessGate(candidate);
  assert.equal(verdict.decision, 'draft');
  assert.equal(verdict.policyVersion, 'rule-gate-v2');
  assert.deepEqual(Object.keys(verdict), ['decision', 'reasons', 'policyVersion']);
  assert.ok(verdict.reasons.includes('explicit-claim-rule'));
  assert.notEqual(verdict.reason, 'no gate provider for candidate kind');
  assert.equal(verdict.decision === 'active', false);
});

test('default assembly registers rule.directive@1 and @2 under owner rule-pack with latest @2 and validates recall data', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m72-a1-schema-') }));
  const registry = rt.services.schemaRegistry;
  assert.deepEqual(registry.list(RULE_TYPE_ID).map((d) => d.schemaVersion), [1, 2]);
  assert.equal(registry.get(RULE_TYPE_ID, 1).owner, 'rule-pack');
  assert.equal(registry.get(RULE_TYPE_ID, 2).owner, 'rule-pack');
  assert.equal(registry.latest(RULE_TYPE_ID).schemaVersion, RULE_SCHEMA_VERSION);
  assert.equal(RULE_SCHEMA_VERSION, 2);
  assert.deepEqual(registry.get(RULE_TYPE_ID, 2), RULE_TYPE_DEFINITION);
  assert.deepEqual(registry.get(RULE_TYPE_ID, 1), RULE_LEGACY_TYPE_DEFINITION);
  const good = { title: '@2 数据', text: '用户明确要求：所有回答先给结论。', recall: { positions: ['task-before'], text: '任务前召回这条规则' } };
  assert.deepEqual(registry.validate(good, RULE_TYPE_ID, 2), []);
  const withSession = { ...good, recall: { positions: ['this-session', 'topic-hit'], text: '本会话及主题命中时召回', sessionId: 'm72-session' } };
  assert.deepEqual(registry.validate(withSession, RULE_TYPE_ID, 2), []);
  assert.ok(registry.validate({ ...good, recall: { positions: ['topic-hit'], text: '额外字段', extra: true } }, RULE_TYPE_ID, 2).length > 0);
});

test('runtime capture writes only @2 draft rules while legacy @1 nodes remain readable through get/list', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m72-a1-capture-') }));
  const pack = rt.services.rulePack;
  const oldData = { title: '旧 @1', text: '用户明确要求：旧规则保持只读。' };
  const legacy = rt.services.writeGate.submit({ kind: 'node.create', typeId: RULE_TYPE_ID, schemaVersion: 1, data: oldData });
  assert.equal(legacy.schemaVersion, 1); assert.equal(legacy.state, 'draft');
  const fresh = pack.capture({ title: '新 @2', text: '用户明确要求：新规则必须填写语义触发条件才能生效。' });
  assert.equal(fresh.schemaVersion, 2); assert.equal(fresh.state, 'draft'); assert.equal(fresh.revision, 1);
  assert.equal(Object.hasOwn(fresh.data, 'recall'), false);
  const recallDraft = pack.capture({ title: '带建议的草稿', text: '用户明确要求：新规则可以带建议召回。', proposedRecall: { positions: ['task-before'], text: '任务前可能适用' } });
  assert.equal(recallDraft.schemaVersion, 2); assert.equal(recallDraft.state, 'draft');
  assert.equal(Object.hasOwn(recallDraft.data, 'recall'), false);
  assert.deepEqual(pack.get(legacy.id).data, oldData);
  assert.equal(pack.get(legacy.id).schemaVersion, 1);
  assert.deepEqual(pack.list().map((node) => node.id).sort(), [legacy.id, fresh.id, recallDraft.id].sort());
  assert.deepEqual(pack.list().map((node) => node.schemaVersion).sort(), [1, 2, 2]);
  assert.equal(rt.services.gamGraph.listNodes({ typeId: RULE_TYPE_ID }).filter((node) => node.schemaVersion === 1).length, 1);
});
