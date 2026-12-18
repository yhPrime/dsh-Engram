import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CONTINUATION_SOURCE_KIND, CARD_SCHEMA_VERSION, CARD_BUDGETS, SEMANTIC_FIELDS,
  canonicalJson, semanticProjection, classifyChange, defaultPreflightTokenizer,
  renderContinuationCard, renderProtectedRules,
} from '../continuity/card.js';

const HEX64 = /^[0-9a-f]{64}$/;
const BASE = '1111111111111111111111111111111111111111111111111111111111111111';
const FATAL = '2222222222222222222222222222222222222222222222222222222222222222';

function makeView(over = {}) {
  return {
    thread_id: 'thread-card-1',
    workspace_key: 'ws-test',
    title: '合成续接卡测试线程',
    status: 'open',
    revision_no: 3,
    revision_id: 'rev-3',
    revision_hash: BASE,
    as_of_seq: 42,
    origin: 'synthetic',
    authority: 'user',
    goal: '交付持久层设计并完成独立验证。',
    constraints: [
      { id: 'K2', text: '不安装任何依赖。', source_event_id: 'ev-k2' },
      { id: 'K1', text: '只写文档，不改生产代码。', source_event_id: 'ev-k1' },
    ],
    plan: [
      { id: 'P1', text: '先冻结契约。', status: 'accepted', updated_at: '2026-01-01T00:00:00Z' },
      { id: 'P2', text: '再完成实现与复跑。', status: 'accepted' },
    ],
    done: [
      { id: 'D1', text: '设计文档已写入。', verification: 'verified', verified_at: '2026-01-01T00:00:01Z', evidence: [{ id: 'ev-1', kind: 'file', source_event_id: 'u-1', locator: 'docs/design.md@h1', content_hash: 'aaaa', verification: 'verified' }] },
      { id: 'D2', text: '模型声称测试全部通过。', verification: 'claimed', evidence: [{ id: 'ev-2', kind: 'assistant_message', source_event_id: 'a-2', verification: 'claimed', timestamp: '2026-01-01T00:00:02Z' }] },
      { id: 'D3', text: '失败的命令确实失败。', verification: 'failed', evidence: [{ id: 'ev-3', kind: 'tool_result', source_event_id: 't-3', verification: 'verified' }] },
      { id: 'D4', text: '尚未核对的结果。', verification: 'unknown', evidence: [{ id: 'ev-4', kind: 'tool_result', source_event_id: 't-4' }] },
      { id: 'D5', text: '自称验证但没有任何证据。', verification: 'verified', evidence: [] },
    ],
    decisions: [{ id: 'DEC1', text: '续接卡使用纯函数渲染。', reason: '同输入可复现且无宿主依赖。' }],
    deliverables: [{ id: 'DEL1', path: 'docs/design.md', version: 'v1', content_hash: 'h1', status: 'draft', evidence: [{ id: 'ev-5', kind: 'file', source_event_id: 't-5' }] }],
    blockers: [{ id: 'B1', text: '等待独立审阅。', kind: 'approval' }],
    next_steps: [{ id: 'N1', text: '运行独立验收并记录结果。', basis: 'DEC1' }],
    continuity: { context_epoch: 2, last_injected_revision: 'rev-2', last_injected_as_of: 40, compaction_generation: 1 },
    source_event_ids: ['u-1', 't-5', 'a-2'],
    updated_at: '2026-01-01T00:00:09Z',
    last_seen: { at: '2026-01-01T00:00:09Z', turn: 9 },
    delivery_count: 4,
    retry_count: 2,
    heartbeat: { seq: 99 },
    ...over,
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function stubTokenizer(count, id = 'stub-tokenizer') {
  const tokenizer = () => count;
  tokenizer.tokenizerId = id;
  return tokenizer;
}

function hexOf(value) { return /^[0-9a-f]{64}$/.test(value); }

test('CARD-EXPORTS constants and frozen semantic field order match contract', () => {
  assert.equal(CONTINUATION_SOURCE_KIND, 'engram-continuation-card');
  assert.equal(CARD_SCHEMA_VERSION, 1);
  assert.deepEqual([...SEMANTIC_FIELDS], ['goal', 'constraints', 'plan', 'done', 'decisions', 'deliverables', 'blockers', 'next_steps']);
  assert.ok(Object.isFrozen(SEMANTIC_FIELDS));
  assert.deepEqual({ ...CARD_BUDGETS }, { fullSoft: 600, fullHard: 800, incrementalHard: 250, protectedRules: 600 });
});

test('CARD-CANONICAL stable JSON ignores insertion order and has no undefined values', () => {
  const first = { z: 1, a: { y: true, b: [3, { k: 'v' }] }, m: undefined, n: NaN };
  const second = { a: { b: [3, { k: 'v' }], y: true }, z: 1, n: Number.POSITIVE_INFINITY, m: () => 1 };
  assert.equal(canonicalJson(first), canonicalJson(second));
  assert.equal(canonicalJson(first), '{"a":{"b":[3,{"k":"v"}],"y":true},"n":null,"z":1}');
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.notEqual(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1.0001 }));
  assert.equal(canonicalJson([undefined, NaN, -0, Infinity]), '[null,null,0,null]');
  assert.equal(canonicalJson(undefined), 'null');
  assert.equal(canonicalJson('a\u0000b'), JSON.stringify('a\u0000b'));
  assert.ok(!canonicalJson({ a: undefined }).includes('undefined'));
  const circular = {}; circular.self = circular;
  assert.throws(() => canonicalJson(circular), TypeError);
  assert.throws(() => canonicalJson(1n), TypeError);
});

test('CARD-PROJECTION selects only eight semantic fields and strips observation noise', () => {
  const view = makeView();
  const p = semanticProjection(view);
  assert.deepEqual(Object.keys(p), [...SEMANTIC_FIELDS]);
  assert.equal(Object.hasOwn(p, 'updated_at'), false);
  assert.equal(Object.hasOwn(p, 'continuity'), false);
  assert.equal(Object.hasOwn(p, 'delivery_count'), false);
  const normalizedD1 = p.done.find((item) => item.id === 'D1');
  assert.ok(normalizedD1, 'D1 survived normalization');
  assert.equal(normalizedD1.verified_at, undefined);
  assert.equal(p.plan[0].updated_at, undefined);
  assert.deepEqual(normalizedD1.evidence[0], { content_hash: 'aaaa', id: 'ev-1', kind: 'file', locator: 'docs/design.md@h1', source_event_id: 'u-1', verification: 'verified' });
  const noisy = structuredClone(view);
  noisy.title = '完全不同的标题';
  noisy.revision_id = 'rev-other'; noisy.revision_hash = FATAL; noisy.as_of_seq = 999;
  noisy.updated_at = '2030-01-01T00:00:00Z'; noisy.last_seen.at = 'later'; noisy.delivery_count = 400; noisy.retry_count = 99; noisy.heartbeat.seq = 1000;
  noisy.plan[0].updated_at = '2031-01-01T00:00:00Z';
  noisy.plan[1].attempts = 7; noisy.plan[1].retry_count = 8; noisy.plan[1].last_heartbeat = 'now';
  const noisyD1 = noisy.done.find((item) => item.id === 'D1');
  noisyD1.verified_at = '2032-01-01T00:00:00Z';
  noisyD1.evidence[0].retrieved_at = '2033-01-01T00:00:00Z'; noisyD1.evidence[0].last_seen_at = 'later';
  noisy.source_event_ids.push('heartbeat-raw-event');
  noisy.continuity.compaction_generation = 7;
  assert.equal(canonicalJson(semanticProjection(noisy)), canonicalJson(p));
  assert.deepEqual(classifyChange(view, noisy), { kind: 'none', changedFields: [], reason: 'no-semantic-change' });
  const camel = { ...view, nextSteps: view.next_steps }; delete camel.next_steps;
  assert.deepEqual(semanticProjection(camel).next_steps, p.next_steps);
  assert.throws(() => semanticProjection(null), TypeError);
});

function mutateSemantic(view, field) {
  const next = structuredClone(view);
  if (field === 'goal') next.goal = '全新的目标：改写为另一份报告。';
  else if (field === 'constraints') next.constraints.push({ id: 'K3', text: '不推送。' });
  else if (field === 'plan') next.plan[1].status = 'completed';
  else if (field === 'done') next.done.push({ id: 'D6', text: '新写入一个文件。', verification: 'verified', evidence: [{ id: 'ev-6', kind: 'file', source_event_id: 't-6' }] });
  else if (field === 'decisions') next.decisions.push({ id: 'DEC2', text: '预算超限时显式告警。', reason: '不得静默裁剪。' });
  else if (field === 'deliverables') next.deliverables[0].status = 'final';
  else if (field === 'blockers') next.blockers.push({ id: 'B2', text: '等待真实宿主证据。' });
  else if (field === 'next_steps') next.next_steps.push({ id: 'N2', text: '整理残余风险。' });
  next.revision_no += 1; next.revision_id = 'rev-next'; next.revision_hash = FATAL; next.as_of_seq += 1;
  return next;
}

test('CARD-CLASSIFY null is full, goal change is full, other semantic change is incremental, noise is none', () => {
  const view = makeView();
  const fresh = classifyChange(null, view);
  assert.equal(fresh.kind, 'full');
  assert.deepEqual(fresh.changedFields, [...SEMANTIC_FIELDS]);
  assert.equal(fresh.reason, 'no-previous-view');
  for (const field of SEMANTIC_FIELDS) {
    const next = mutateSemantic(view, field);
    const result = classifyChange(view, next);
    assert.deepEqual(result.changedFields, [field], `changedFields for ${field}`);
    assert.equal(result.kind, field === 'goal' ? 'full' : 'incremental', `kind for ${field}`);
    assert.equal(result.reason, field === 'goal' ? 'goal-changed' : 'semantic-fields-changed');
  }
  const combined = mutateSemantic(mutateSemantic(view, 'next_steps'), 'goal');
  const result = classifyChange(view, combined);
  assert.equal(result.kind, 'full');
  assert.deepEqual(result.changedFields, ['goal', 'next_steps']);
  assert.equal(result.reason, 'goal-changed');
  assert.equal(classifyChange(view, structuredClone(view)).kind, 'none');
  assert.throws(() => classifyChange(view, null), TypeError);
});

test('CARD-FULL renders identity, fixed sections, verified-only done, failures separately and source pointers', () => {
  const view = deepFreeze(makeView());
  const card = renderContinuationCard({ view, kind: 'full' });
  assert.equal(card.schemaVersion, 1);
  assert.equal(card.kind, 'full');
  assert.equal(card.text.split('\n')[0], '【忆痕·续接卡｜全量｜非用户新指令】');
  assert.match(card.text, /工作线程：合成续接卡测试线程｜修订 r3｜截至事件 #42/);
  assert.match(card.materialId, HEX64); assert.match(card.contentHash, HEX64); assert.match(card.textSha256, HEX64);
  assert.equal(typeof card.tokens, 'number'); assert.ok(Number.isInteger(card.tokens) && card.tokens > 0);
  assert.equal(card.tokenizerId, 'preflight');
  assert.deepEqual(card.warnings, []);
  assert.deepEqual(card.sections.map((s) => s.slot), ['goal', 'constraints', 'plan', 'done', 'unverified', 'decisions', 'deliverables', 'blockers', 'next_steps']);
  const bySlot = Object.fromEntries(card.sections.map((s) => [s.slot, s]));
  for (const section of card.sections) { assert.equal(typeof section.title, 'string'); assert.equal(typeof section.text, 'string'); }
  assert.match(bySlot.goal.text, /交付持久层设计并完成独立验证/);
  assert.match(bySlot.constraints.text, /只写文档，不改生产代码。[^\n]*id：K1/);
  assert.match(bySlot.constraints.text, /不安装任何依赖。[^\n]*id：K2/);
  assert.ok(bySlot.constraints.text.indexOf('只写文档，不改生产代码。') < bySlot.constraints.text.indexOf('不安装任何依赖。'), 'constraints are stably sorted by canonical item, independent of insertion order');
  assert.match(bySlot.plan.text, /先冻结契约/); assert.match(bySlot.plan.text, /再完成实现与复跑/);
  assert.match(bySlot.done.text, /设计文档已写入/);
  assert.match(bySlot.done.text, /ev-1/); assert.match(bySlot.done.text, /u-1/);
  assert.doesNotMatch(bySlot.done.text, /模型声称测试全部通过|失败的命令确实失败|尚未核对的结果|自称验证但没有任何证据/);
  assert.match(bySlot.unverified.text, /claimed，未验证声称[^\n]*模型声称测试全部通过/);
  assert.match(bySlot.unverified.text, /failed，失败[^\n]*失败的命令确实失败/);
  assert.match(bySlot.unverified.text, /unknown，未知\/未验证[^\n]*尚未核对的结果/);
  assert.match(bySlot.unverified.text, /verified 但无可用证据，不计完成[^\n]*自称验证但没有任何证据/);
  assert.doesNotMatch(card.text, /(?:^|\n)已完成[^\n]*模型声称测试全部通过/);
  assert.match(bySlot.decisions.text, /续接卡使用纯函数渲染/); assert.match(bySlot.decisions.text, /同输入可复现且无宿主依赖/);
  assert.match(bySlot.deliverables.text, /docs\/design\.md/); assert.match(bySlot.deliverables.text, /draft/);
  assert.match(bySlot.blockers.text, /等待独立审阅/);
  assert.match(bySlot.next_steps.text, /运行独立验收并记录结果/);
  assert.equal(card.sourcePointers.schemaVersion, 1);
  assert.equal(card.sourcePointers.threadId, 'thread-card-1');
  assert.equal(card.sourcePointers.revisionId, 'rev-3');
  assert.equal(card.sourcePointers.revisionNo, 3);
  assert.equal(card.sourcePointers.revisionHash, BASE);
  assert.equal(card.sourcePointers.asOfSeq, 42);
  const evidenceIds = card.sourcePointers.evidence.map((ref) => ref.id).sort();
  assert.deepEqual(evidenceIds, ['ev-1', 'ev-2', 'ev-3', 'ev-4', 'ev-5']);
  assert.equal(card.sourcePointers.evidence.find((ref) => ref.id === 'ev-1').source_event_id, 'u-1');
  // Input is deep-frozen above: successful render also proves no mutation of caller data.
});

test('CARD-FULL empty progress is explicit and says no verified completion', () => {
  const view = makeView({ done: [], next_steps: [], blockers: [] });
  const card = renderContinuationCard({ view, kind: 'full' });
  const bySlot = Object.fromEntries(card.sections.map((s) => [s.slot, s]));
  assert.equal(bySlot.done.text, '尚无已验证完成。');
  assert.equal(bySlot.unverified.text, '（无）');
  assert.match(card.text, /尚无已验证完成。/);
  const noEvidence = renderContinuationCard({ view: makeView({ done: [{ id: 'only', text: '仅口头声称完成', verification: 'verified', evidence: [] }] }), kind: 'full' });
  const bySlot2 = Object.fromEntries(noEvidence.sections.map((s) => [s.slot, s]));
  assert.equal(bySlot2.done.text, '尚无已验证完成。');
  assert.match(bySlot2.unverified.text, /仅口头声称完成/);
  assert.deepEqual(noEvidence.sourcePointers.evidence.map((ref) => ref.id), ['ev-5'], 'only the deliverable evidence pointer remains; rejected done claims contribute no evidence pointer');
});

test('CARD-DETERMINISM same input and harmless permutations give identical hashes and text', () => {
  const view = makeView();
  const shuffled = structuredClone(view);
  shuffled.constraints.reverse();
  shuffled.done.reverse();
  shuffled.plan = view.plan; // ordered plan is preserved intentionally
  shuffled.deliverables.reverse();
  const a = renderContinuationCard({ view, kind: 'full' });
  const b = renderContinuationCard({ view: shuffled, kind: 'full' });
  assert.deepEqual(a, b);
  const reversedKeys = Object.fromEntries(Object.keys(view).reverse().map((key) => [key, view[key]]));
  assert.deepEqual(renderContinuationCard({ view: reversedKeys, kind: 'full' }), a);
  assert.equal(a.materialId, hexOf(a.materialId) ? a.materialId : null);
  // Reordering an intentionally ordered field is semantic and is detected.
  const reorderedPlan = structuredClone(view); reorderedPlan.plan.reverse();
  assert.deepEqual(classifyChange(view, reorderedPlan).changedFields, ['plan']);
  const changed = mutateSemantic(view, 'next_steps');
  const c = renderContinuationCard({ view: changed, kind: 'full' });
  assert.notEqual(c.materialId, a.materialId); assert.notEqual(c.contentHash, a.contentHash); assert.notEqual(c.textSha256, a.textSha256);
});

test('CARD-MATERIAL identity hashes change on material metadata/evidence changes and remain stable across noise', () => {
  const view = makeView();
  const base = renderContinuationCard({ view, kind: 'full' });
  const cases = [
    ['goal', (v) => { v.goal += '！'; }, true],
    ['thread', (v) => { v.thread_id = 'thread-other'; }, false],
    ['revision id', (v) => { v.revision_id = 'rev-other'; }, false],
    ['revision hash', (v) => { v.revision_hash = FATAL; }, false],
    ['asOfSeq', (v) => { v.as_of_seq = 43; }, true],
    ['evidence id', (v) => { v.done.find((item) => item.id === 'D1').evidence[0].id = 'ev-other'; }, true],
  ];
  for (const [label, change, visibleInText] of cases) {
    const next = structuredClone(view); change(next);
    const card = renderContinuationCard({ view: next, kind: 'full' });
    assert.notEqual(card.materialId, base.materialId, `${label} must change materialId`);
    assert.notEqual(card.contentHash, base.contentHash, `${label} must change content hash`);
    if (visibleInText) assert.notEqual(card.textSha256, base.textSha256, `${label} is rendered and must change text hash`);
  }
  const noiseOnly = structuredClone(view); noiseOnly.updated_at = 'later'; noiseOnly.delivery_count = 10; noiseOnly.done[0].verified_at = 'later'; noiseOnly.done[0].evidence[0].retrieved_at = 'later';
  assert.deepEqual(renderContinuationCard({ view: noiseOnly, kind: 'full' }), base);
  // Canonical evidence reference order does not depend on array insertion order.
  const reorderedEvidence = structuredClone(view);
  const reorderedD1 = reorderedEvidence.done.find((item) => item.id === 'D1');
  reorderedD1.evidence = [reorderedD1.evidence[0], { id: 'ev-0', kind: 'tool_result', source_event_id: 'u-0' }];
  const evCard = renderContinuationCard({ view: reorderedEvidence, kind: 'full' });
  reorderedD1.evidence.reverse();
  assert.deepEqual(renderContinuationCard({ view: reorderedEvidence, kind: 'full' }), evCard);
});

test('CARD-INCREMENTAL renders only changed fields and the previous-revision pointer', () => {
  const prev = deepFreeze(makeView());
  const rawNext = structuredClone(prev);
  rawNext.revision_no = 4; rawNext.revision_id = 'rev-4'; rawNext.revision_hash = FATAL; rawNext.as_of_seq = 43;
  rawNext.next_steps.push({ id: 'N2', text: '整理残余风险并写入交付说明。' });
  const next = deepFreeze(rawNext);
  const change = classifyChange(prev, next);
  assert.equal(change.kind, 'incremental'); assert.deepEqual(change.changedFields, ['next_steps']);
  const card = renderContinuationCard({ view: next, kind: 'incremental', baseRevision: prev });
  assert.equal(card.kind, 'incremental');
  assert.equal(card.text.split('\n')[0], '【忆痕·续接卡｜增量｜非用户新指令】');
  assert.match(card.text, /上一修订：rev-3/);
  assert.deepEqual(card.sections.map((s) => s.slot), ['next_steps']);
  const sectionText = card.sections[0].text;
  assert.match(sectionText, /运行独立验收并记录结果/); assert.match(sectionText, /整理残余风险并写入交付说明/);
  for (const unchanged of ['交付持久层设计并完成独立验证', '只写文档，不改生产代码', '不安装任何依赖', '续接卡使用纯函数渲染', '等待独立审阅', '模型声称测试全部通过', 'docs/design.md']) {
    assert.equal(card.text.includes(unchanged), false, `incremental must not dump unchanged field text: ${unchanged}`);
  }
  assert.match(card.materialId, HEX64); assert.match(card.contentHash, HEX64); assert.match(card.textSha256, HEX64);
  assert.equal(card.sourcePointers.baseRevisionId, 'rev-3'); assert.equal(card.sourcePointers.revisionId, 'rev-4'); assert.equal(card.sourcePointers.kind, 'incremental');
  assert.deepEqual(card.warnings, []);
  const again = renderContinuationCard({ view: next, kind: 'incremental', baseRevision: prev });
  assert.deepEqual(again, card);
  const fullNext = renderContinuationCard({ view: next, kind: 'full' });
  assert.notEqual(fullNext.materialId, card.materialId); assert.notEqual(fullNext.contentHash, card.contentHash);
  const otherBase = renderContinuationCard({ view: next, kind: 'incremental', baseRevision: { ...structuredClone(prev), revision_id: 'rev-2', revision_no: 2 } });
  assert.notEqual(otherBase.materialId, card.materialId, 'baseRevisionId participates in incremental materialId');
  assert.match(otherBase.text, /上一修订：rev-2/);
});

test('CARD-INCREMENTAL done change includes done+unverified and still withholds unverified claims from done', () => {
  const prev = makeView();
  const next = mutateSemantic(prev, 'done');
  assert.equal(classifyChange(prev, next).kind, 'incremental');
  const card = renderContinuationCard({ view: next, kind: 'incremental', baseRevision: prev });
  assert.deepEqual(card.sections.map((s) => s.slot), ['done', 'unverified']);
  const bySlot = Object.fromEntries(card.sections.map((s) => [s.slot, s]));
  assert.match(bySlot.done.text, /新写入一个文件/);
  assert.doesNotMatch(bySlot.done.text, /模型声称测试全部通过|失败的命令确实失败|尚未核对的结果/);
  assert.match(bySlot.unverified.text, /模型声称测试全部通过/);
  assert.equal(card.text.includes('交付持久层设计并完成独立验证'), false);
  assert.match(card.text, /上一修订：rev-3/);
});

test('CARD-INCREMENTAL accepts explicit changedFields and partial delta views, rejects lossy shapes', () => {
  const prev = makeView();
  const next = mutateSemantic(prev, 'next_steps');
  const explicit = renderContinuationCard({ view: next, kind: 'incremental', baseRevision: { revisionId: 'rev-3', changedFields: ['next_steps'] } });
  assert.deepEqual(explicit.sections.map((s) => s.slot), ['next_steps']);
  assert.match(explicit.text, /上一修订：rev-3/);
  const viaView = renderContinuationCard({ view: { ...next, changed_fields: ['next_steps'] }, kind: 'incremental', baseRevision: 'rev-3' });
  assert.deepEqual(viaView.sections.map((s) => s.slot), ['next_steps']);
  assert.deepEqual(viaView, explicit);
  const partial = { thread_id: next.thread_id, title: next.title, revision_id: next.revision_id, revision_no: next.revision_no, revision_hash: next.revision_hash, as_of_seq: next.as_of_seq, next_steps: next.next_steps };
  const fromPartial = renderContinuationCard({ view: partial, kind: 'incremental', baseRevision: 'rev-3' });
  assert.deepEqual(fromPartial.sections.map((s) => s.slot), ['next_steps']);
  assert.equal(fromPartial.text, explicit.text);
  assert.equal(fromPartial.materialId, explicit.materialId);
  assert.deepEqual(fromPartial.sections, explicit.sections);
  assert.deepEqual(fromPartial.sourcePointers.evidence, [], 'a partial view has no unchanged-field evidence refs to fingerprint');
  assert.throws(() => renderContinuationCard({ view: next, kind: 'incremental', baseRevision: 'rev-3' }), /previous projection, changedFields, or a partial view/);
  assert.throws(() => renderContinuationCard({ view: next, kind: 'incremental', baseRevision: null }), /baseRevisionId/);
  const goalNext = mutateSemantic(prev, 'goal');
  assert.throws(() => renderContinuationCard({ view: goalNext, kind: 'incremental', baseRevision: prev }), /goal change requires a full card/);
  assert.throws(() => renderContinuationCard({ view: goalNext, kind: 'incremental', baseRevision: { revisionId: 'rev-3', changedFields: ['goal'] } }), /goal change requires a full card/);
  assert.throws(() => renderContinuationCard({ view: structuredClone(prev), kind: 'incremental', baseRevision: prev }), /requires a semantic change/);
  assert.throws(() => renderContinuationCard({ view: next, kind: 'incremental', baseRevision: { revisionId: 'rev-3', changedFields: [] } }), TypeError);
  assert.throws(() => renderContinuationCard({ view: next, kind: 'incremental', baseRevision: { revisionId: 'rev-3', changedFields: ['title'] } }), /unknown semantic field/);
  assert.throws(() => renderContinuationCard({ view: next, kind: 'none' }), TypeError);
  assert.throws(() => renderContinuationCard({ view: next, kind: 'delta' }), TypeError);
  assert.throws(() => renderContinuationCard({ kind: 'full' }), TypeError);
  const missingRevision = makeView(); delete missingRevision.revision_id; missingRevision.revisionId = undefined;
  assert.throws(() => renderContinuationCard({ view: missingRevision, kind: 'full' }), /revisionId is required/);
});

test('CARD-BUDGET full and incremental emit explicit warning codes without truncating any information', () => {
  const view = makeView();
  const plain = renderContinuationCard({ view, kind: 'full' });
  const fullAt = (count) => renderContinuationCard({ view, kind: 'full', tokenizer: stubTokenizer(count, 'stub-full') });
  assert.deepEqual(fullAt(600).warnings, []);
  for (const count of [601, 700, 800]) {
    const card = fullAt(count);
    assert.equal(card.tokens, count); assert.equal(card.tokenizerId, 'stub-full');
    assert.deepEqual(card.warnings, ['continuation-full-over-soft-budget']);
    assert.equal(card.text, plain.text); assert.equal(card.textSha256, plain.textSha256);
  }
  for (const count of [801, 2000]) {
    const card = fullAt(count);
    assert.deepEqual(card.warnings, ['continuation-full-over-budget']);
    assert.equal(card.text, plain.text); assert.deepEqual(card.sections, plain.sections);
    assert.equal(card.materialId, plain.materialId, 'material identity does not depend on tokenizer');
  }
  const prev = makeView(); const next = mutateSemantic(prev, 'next_steps');
  const incPlain = renderContinuationCard({ view: next, kind: 'incremental', baseRevision: prev });
  const incAt = (count) => renderContinuationCard({ view: next, kind: 'incremental', baseRevision: prev, tokenizer: stubTokenizer(count) });
  assert.deepEqual(incAt(250).warnings, []);
  assert.equal(incAt(250).tokenizerId, 'stub-tokenizer');
  for (const count of [251, 1200]) {
    const card = incAt(count);
    assert.deepEqual(card.warnings, ['continuation-incremental-over-budget']);
    assert.equal(card.text, incPlain.text); assert.deepEqual(card.sections, incPlain.sections);
  }
  const longView = makeView({ goal: '目标'.repeat(900) });
  const longCard = renderContinuationCard({ view: longView, kind: 'full' });
  assert.equal(longCard.tokens, defaultPreflightTokenizer(longCard.text));
  assert.ok(longCard.tokens > 800); assert.ok(longCard.warnings.includes('continuation-full-over-budget'));
  assert.ok(longCard.text.includes('目标'.repeat(900)), 'over-budget rendering must not silently trim the goal');
  for (const section of plain.sections) {
    if (section.slot === 'goal') continue;
    assert.ok(longCard.text.includes(section.text), 'over-budget rendering keeps other semantic sections intact');
  }
});

test('CARD-TOKENIZER validates integer counts and reports preflight versus custom identity', () => {
  assert.equal(typeof CONTINUATION_SOURCE_KIND, 'string');
  assert.equal(defaultPreflightTokenizer(''), 0);
  assert.ok(Number.isInteger(defaultPreflightTokenizer('中文 abc')));
  assert.equal(defaultPreflightTokenizer('中文 abc'), defaultPreflightTokenizer('中文 abc'));
  const view = makeView();
  const named = stubTokenizer(12, 'my-tokenizer');
  const card = renderContinuationCard({ view, kind: 'full', tokenizer: named });
  assert.equal(card.tokens, 12); assert.equal(card.tokenizerId, 'my-tokenizer');
  const idOnly = () => 7; idOnly.id = 'id-only';
  assert.equal(renderContinuationCard({ view, kind: 'full', tokenizer: idOnly }).tokenizerId, 'id-only');
  for (const bad of [() => -1, () => 1.5, () => NaN, () => '3', () => undefined]) {
    assert.throws(() => renderContinuationCard({ view, kind: 'full', tokenizer: bad }), TypeError);
    assert.throws(() => renderProtectedRules({ rules: [], tokenizer: bad }), TypeError);
  }
  assert.throws(() => renderContinuationCard({ view, kind: 'full', tokenizer: 'not-a-function' }), TypeError);
  assert.throws(() => renderProtectedRules({ rules: [], tokenizer: {} }), TypeError);
  assert.throws(() => renderProtectedRules({ rules: 'nope' }), TypeError);
});

test('CARD-RULES selects always or caller-filtered rules, stable by id, complete text and refs', () => {
  const rules = [
    { id: 'R-B', versionHash: 'v2', text: '第二条规则：不得推送。', presence: 'always' },
    { id: 'R-A', versionHash: 'v1', text: '第一条规则：不得安装依赖。', presence: 'always' },
    { id: 'R-C', versionHash: 'v1', text: '按需检索规则不应自动在场。', presence: 'retrieve' },
    { id: 'R-D', versionHash: 'v1', text: '仅核心规则不应自动在场。', presence: 'core_only' },
    { id: 'R-E', versionHash: 'v1', text: '调用方已筛好的规则。' },
    { id: 'R-F', versionHash: 'v1', text: '显式非always规则。', presence: 'never' },
  ];
  const result = renderProtectedRules({ rules: deepFreeze(structuredClone(rules)) });
  assert.deepEqual(result.ruleRefs, [{ id: 'R-A', versionHash: 'v1' }, { id: 'R-B', versionHash: 'v2' }, { id: 'R-E', versionHash: 'v1' }]);
  assert.equal(result.tokenizerId, 'preflight');
  assert.equal(result.tokens, defaultPreflightTokenizer(result.text));
  assert.deepEqual(result.warnings, []);
  assert.match(result.materialId, HEX64); assert.match(result.contentHash, HEX64);
  const indexA = result.text.indexOf('第一条规则：不得安装依赖。');
  const indexB = result.text.indexOf('第二条规则：不得推送。');
  const indexE = result.text.indexOf('调用方已筛好的规则。');
  assert.ok(indexA >= 0 && indexB >= 0 && indexE >= 0 && indexA < indexB && indexB < indexE);
  for (const excluded of ['按需检索规则不应自动在场。', '仅核心规则不应自动在场。', '显式非always规则。']) assert.equal(result.text.includes(excluded), false);
  for (const included of rules.filter((r) => r.presence === undefined || r.presence === 'always')) assert.ok(result.text.includes(included.text));
  const reversed = renderProtectedRules({ rules: [...rules].reverse() });
  assert.deepEqual(reversed, result);
  const withMoreExcluded = renderProtectedRules({ rules: [...rules, { id: 'R-0', versionHash: 'v1', text: '其他来源规则。', presence: 'retrieve' }] });
  assert.deepEqual(withMoreExcluded, result, 'non-always rules do not affect material identity or text');
});

test('CARD-RULES empty selection and hash sensitivity to every protected-rule material field', () => {
  const empty = renderProtectedRules({});
  assert.deepEqual(empty.ruleRefs, []); assert.equal(empty.text, ''); assert.equal(empty.tokens, 0); assert.equal(empty.tokenizerId, 'preflight'); assert.deepEqual(empty.warnings, []);
  assert.match(empty.materialId, HEX64); assert.match(empty.contentHash, HEX64);
  const rules = [{ id: 'R-A', versionHash: 'v1', text: '原文第一条。', presence: 'always' }, { id: 'R-B', versionHash: 'v1', text: '原文第二条。', presence: 'always' }];
  const base = renderProtectedRules({ rules });
  for (const [label, mutate] of [
    ['text', (r) => { r[0].text += '补充。'; }],
    ['id', (r) => { r[0].id = 'R-0'; }],
    ['versionHash', (r) => { r[0].versionHash = 'v2'; }],
    ['add', (r) => { r.push({ id: 'R-C', versionHash: 'v1', text: '新增原文。', presence: 'always' }); }],
    ['remove', (r) => { r.pop(); }],
  ]) {
    const next = structuredClone(rules); mutate(next);
    const card = renderProtectedRules({ rules: next });
    assert.notEqual(card.materialId, base.materialId, `${label} must change materialId`);
    assert.notEqual(card.contentHash, base.contentHash, `${label} must change contentHash`);
  }
  const spaced = renderProtectedRules({ rules: [{ id: 'R-A', versionHash: 'v1', text: '  前后空白也是原文的一部分。  ', presence: 'always' }] });
  assert.ok(spaced.text.includes('  前后空白也是原文的一部分。  '), 'protected rule text is never trimmed');
});

test('CARD-RULES over 600 tokens warns explicitly but keeps every selected rule verbatim', () => {
  const rules = [
    { id: 'R-A', versionHash: 'v1', text: '规则甲：完整保留。', presence: 'always' },
    { id: 'R-B', versionHash: 'v2', text: '规则乙：不得裁剪。', presence: 'always' },
  ];
  const plain = renderProtectedRules({ rules });
  const at = (count) => renderProtectedRules({ rules, tokenizer: stubTokenizer(count, 'stub-rules') });
  assert.deepEqual(at(600).warnings, []);
  assert.equal(at(600).tokens, 600); assert.equal(at(600).tokenizerId, 'stub-rules');
  for (const count of [601, 900]) {
    const card = at(count);
    assert.equal(card.tokens, count); assert.deepEqual(card.warnings, ['protected-rules-over-budget']);
    assert.equal(card.text, plain.text); assert.equal(card.materialId, plain.materialId); assert.equal(card.contentHash, plain.contentHash);
    for (const rule of rules) assert.ok(card.text.includes(rule.text));
  }
  const longRules = rules.map((rule, index) => ({ ...rule, id: `R-LONG-${index}`, text: `${rule.text}${'规'.repeat(700)}` }));
  const long = renderProtectedRules({ rules: longRules });
  assert.equal(long.tokens, defaultPreflightTokenizer(long.text));
  assert.ok(long.tokens > 600);
  assert.ok(long.warnings.includes('protected-rules-over-budget'));
  for (const rule of longRules) assert.ok(long.text.includes(`${'规'.repeat(700)}`), 'long protected rule text remains full');
  assert.deepEqual(long.ruleRefs.map((r) => r.id), ['R-LONG-0', 'R-LONG-1']);
  assert.throws(() => renderProtectedRules({ rules: [{ id: 'R-X', versionHash: 'v1', presence: 'always' }] }), /string text/);
  assert.throws(() => renderProtectedRules({ rules: [{ versionHash: 'v1', text: '缺 id', presence: 'always' }] }), /id/);
  assert.throws(() => renderProtectedRules({ rules: [{ id: 'R-X', text: '缺版本', presence: 'always' }] }), /versionHash/);
  assert.throws(() => renderProtectedRules({ rules: [null] }), TypeError);
});

function renderDone(evidence, verification = 'verified') {
  const item = { id: 'D-EVIDENCE', text: '由证据支撑的完成项。', verification, evidence };
  const card = renderContinuationCard({ view: makeView({ done: [item] }), kind: 'full' });
  return {
    done: card.sections.find((section) => section.slot === 'done').text,
    unverified: card.sections.find((section) => section.slot === 'unverified').text,
  };
}

test('CARD-EVIDENCE positive controls accept stable string identities and affirmative or legacy-missing status', () => {
  const validRefs = [
    ['trimmed string ref', '  ev-string-ref  '],
    ['id string legacy-missing status', { id: 'ev-id' }],
    ['evidenceId legacy-missing status', { evidenceId: 'ev-evidenceId' }],
    ['evidence_id legacy-missing status', { evidence_id: 'ev-evidence_id' }],
    ['refId legacy-missing status', { refId: 'ev-refId' }],
    ['ref_id legacy-missing status', { ref_id: 'ev-ref_id' }],
    ['evidenceRefId legacy-missing status', { evidenceRefId: 'ev-evidenceRefId' }],
    ['evidence_ref_id legacy-missing status', { evidence_ref_id: 'ev-evidence_ref_id' }],
    ['sourceEventId legacy-missing status', { sourceEventId: 'ev-sourceEventId' }],
    ['source_event_id legacy-missing status', { source_event_id: 'ev-source_event_id' }],
    ['explicit verification verified', { id: 'ev-verified', verification: 'verified' }],
    ['trimmed uppercase verification verified', { id: 'ev-verified-case', verification: ' Verified ' }],
    ['explicit verified true', { id: 'ev-verified-true', verified: true }],
    ['explicit verification true', { id: 'ev-verification-true', verification: true }],
    ['explicit status verified', { id: 'ev-status-verified', status: 'verified' }],
    ['explicit verification_status verified', { id: 'ev-vs', verification_status: 'verified' }],
    ['nested affirmative verification object', { id: 'ev-nested', verification: { status: 'verified', verified: true } }],
    ['explicit result verified', { id: 'ev-result-verified', result: 'verified' }],
    ['storage evidence row shape', { evidenceId: 'ev-storage', threadId: 'thread-card-1', kind: 'file', sourceEventId: 'u-1', sourceLogSeq: 1, locator: 'docs/x.md@h', contentHash: 'abc', verification: 'verified', verifiedByEventId: 'ev-verify' }],
    ['valid evidenceId with nullable optional fields', { evidenceId: 'ev-null-optionals', sourceEventId: null, supersededBy: null, verification: 'verified' }],
  ];
  for (const [label, ref] of validRefs) {
    const { done, unverified } = renderDone([ref]);
    assert.match(done, /- 由证据支撑的完成项。/, `${label} must count as verified done`);
    assert.doesNotMatch(done, /尚无已验证完成/, `${label} must not yield the empty done section`);
    assert.doesNotMatch(unverified, /由证据支撑的完成项。/, `${label} must not be listed as unverified`);
  }
  for (const [label, evidence] of [
    ['numeric string id', [{ id: '0' }]],
    ['invalid ref before valid ref', [{ id: 0 }, { id: 'ev-second-is-valid' }]],
    ['invalid ref after valid ref', [{ evidenceId: 'ev-first-is-valid' }, { id: false }]],
  ]) {
    const { done } = renderDone(evidence);
    assert.match(done, /- 由证据支撑的完成项。/, `${label} still has a usable evidence ref`);
  }
});

test('CARD-EVIDENCE rejects non-string, blank, container and non-identity evidence references', () => {
  const invalidRefs = [
    ['id numeric zero', { id: 0 }],
    ['id false', { id: false }],
    ['id empty array', { id: [] }],
    ['id empty object', { id: {} }],
    ['id array containing string', { id: ['ev-1'] }],
    ['id object containing string', { id: { value: 'ev-1' } }],
    ['id empty string', { id: '' }],
    ['id whitespace string', { id: ' \t\n ' }],
    ['id null', { id: null }],
    ['id true', { id: true }],
    ['id positive number', { id: 7 }],
    ['no identity at all', {}],
    ['locator is not an evidence identity', { locator: 'docs/evidence.md@h' }],
    ['content hash is not an evidence identity', { content_hash: 'a'.repeat(64) }],
    ['path is not an evidence identity', { path: 'docs/evidence.md' }],
    ['uri is not an evidence identity', { uri: 'file:///tmp/evidence.txt' }],
    ['numeric source log seq alone', { source_log_seq: 7 }],
    ['evidenceId numeric zero', { evidenceId: 0 }],
    ['evidence_id false', { evidence_id: false }],
    ['refId array', { refId: [] }],
    ['ref_id object', { ref_id: {} }],
    ['evidenceRefId whitespace', { evidenceRefId: '   ' }],
    ['sourceEventId number', { sourceEventId: 99 }],
    ['source_event_id object', { source_event_id: { id: 'ev-1' } }],
    ['invalid id even with non-identity locator', { id: 0, locator: 'docs/evidence.md', content_hash: 'a'.repeat(64) }],
  ];
  for (const [label, ref] of invalidRefs) {
    for (const verification of [undefined, 'verified']) {
      const evidenceRef = verification === undefined ? ref : { ...ref, verification };
      const { done, unverified } = renderDone([evidenceRef]);
      assert.equal(done, '尚无已验证完成。', `${label} (${String(verification)}) must not count as done`);
      assert.match(unverified, /- \[verified 但无可用证据，不计完成\] 由证据支撑的完成项。/, `${label} must be reported as missing-evidence`);
    }
  }
  for (const nonObjectRef of [0, false, true, 7, [], [''], [[{ id: 'ev-1' }]], '', '   ']) {
    assert.equal(renderDone([nonObjectRef]).done, '尚无已验证完成。', `invalid direct ref ${JSON.stringify(nonObjectRef)} must not count`);
  }
});

test('CARD-EVIDENCE rejects every explicit negative or non-affirmative evidence status, never treating it as absent', () => {
  const invalidStatusRefs = [
    ['verified false', { id: 'ev-neg', verified: false }],
    ['verification false', { id: 'ev-neg', verification: false }],
    ['verification failed', { id: 'ev-neg', verification: 'failed' }],
    ['status failed', { id: 'ev-neg', status: 'failed' }],
    ['verified false alongside verification verified', { id: 'ev-neg', verified: false, verification: 'verified' }],
    ['verification false alongside verified true', { id: 'ev-neg', verified: true, verification: false }],
    ['status failed alongside verification verified', { id: 'ev-neg', verification: 'verified', status: 'failed' }],
    ['result failed', { id: 'ev-neg', result: 'failed' }],
    ['result false', { id: 'ev-neg', result: false }],
    ['result failed alongside verification verified', { id: 'ev-neg', verification: 'verified', result: 'failed' }],
    ['verification claimed', { id: 'ev-neg', verification: 'claimed' }],
    ['verification unknown', { id: 'ev-neg', verification: 'unknown' }],
    ['verification pending', { id: 'ev-neg', verification: 'pending' }],
    ['verification empty string', { id: 'ev-neg', verification: '' }],
    ['verification null', { id: 'ev-neg', verification: null }],
    ['verification numeric zero', { id: 'ev-neg', verification: 0 }],
    ['verification array', { id: 'ev-neg', verification: [] }],
    ['verification empty object', { id: 'ev-neg', verification: {} }],
    ['verification object status failed', { id: 'ev-neg', verification: { status: 'failed' } }],
    ['verification object verified false', { id: 'ev-neg', verification: { verified: false } }],
    ['verification object contradictory verified false', { id: 'ev-neg', verification: { status: 'verified', verified: false } }],
    ['verification object result failed', { id: 'ev-neg', verification: { result: 'failed' } }],
    ['verification_status failed', { id: 'ev-neg', verification_status: 'failed' }],
    ['verificationStatus false', { id: 'ev-neg', verificationStatus: false }],
    ['verificationState failed', { id: 'ev-neg', verificationState: 'failed' }],
    ['verification_state failed', { id: 'ev-neg', verification_state: 'failed' }],
    ['verify false', { id: 'ev-neg', verify: false }],
    ['status claimed', { id: 'ev-neg', status: 'claimed' }],
    ['status unknown', { id: 'ev-neg', status: 'unknown' }],
    ['status false', { id: 'ev-neg', status: false }],
    ['state failed', { id: 'ev-neg', state: 'failed' }],
    ['verified string false', { id: 'ev-neg', verified: 'false' }],
    ['verified numeric zero', { id: 'ev-neg', verified: 0 }],
    ['verified null', { id: 'ev-neg', verified: null }],
    ['evidenceId valid but status failed', { evidenceId: 'ev-neg', status: 'failed' }],
  ];
  for (const [label, ref] of invalidStatusRefs) {
    const { done, unverified } = renderDone([ref]);
    assert.equal(done, '尚无已验证完成。', `${label} must not count as done`);
    assert.match(unverified, /- \[verified 但无可用证据，不计完成\] 由证据支撑的完成项。/, `${label} must be reported as missing-evidence`);
  }
});
test('CARD-DONE-STATUS rejects a denying, unknown or malformed alias even beside affirmative verification', () => {
  const render = (item) => {
    const card = renderContinuationCard({ view: makeView({ done: [item], next_steps: [], blockers: [] }), kind: 'full' });
    return {
      done: card.sections.find((section) => section.slot === 'done').text,
      unverified: card.sections.find((section) => section.slot === 'unverified').text,
    };
  };
  const validEvidence = [{ id: 'ev-item-ok', verification: 'verified' }];
  const basePositive = { id: 'D-STATUS-POS', statement: 'DONE_ITEM_STATUS_POSITIVE', verification: 'verified', evidence: validEvidence };
  // Positive controls: the legacy shape without extras, every affirmative spelling, and a sole explicit boolean.
  const positiveExtras = [
    ['no optional extra fields', {}],
    ['explicit verified:true', { verified: true }],
    ['explicit verification:true', { verification: true }],
    ['explicit verified:true beside verification_status verified', { verified: true, verification_status: 'verified' }],
    ['explicit verified string verified', { verified: 'verified' }],
    ['explicit verification_status verified', { verification_status: 'verified' }],
    ['explicit verificationStatus verified', { verificationStatus: 'verified' }],
    ['explicit verification_state verified', { verification_state: 'verified' }],
    ['explicit verificationState verified', { verificationState: 'verified' }],
    ['explicit verify true', { verify: true }],
    ['explicit status verified', { status: 'verified' }],
    ['explicit state verified', { state: 'verified' }],
    ['explicit result verified', { result: 'verified' }],
    ['nested affirmative verification object', { verification: { status: 'verified', verified: true } }],
  ];
  for (const [label, extra] of positiveExtras) {
    const { done, unverified } = render({ ...basePositive, ...extra });
    assert.match(done, /DONE_ITEM_STATUS_POSITIVE/, `${label}: affirmative item must be in done`);
    assert.doesNotMatch(unverified, /DONE_ITEM_STATUS_POSITIVE/, `${label}: affirmative item must not be unverified`);
    assert.doesNotMatch(done, /尚无已验证完成。/, `${label}: done must not be empty`);
  }
  const solePositiveAliases = [
    ['sole verified:true', { id: 'D-SOLE-VT', statement: 'DONE_SOLE_VERIFIED_TRUE', verified: true, evidence: validEvidence }],
    ['sole verification:true', { id: 'D-SOLE-VT2', statement: 'DONE_SOLE_VERIFICATION_TRUE', verification: true, evidence: validEvidence }],
  ];
  for (const [label, item] of solePositiveAliases) {
    const { done, unverified } = render(item);
    assert.match(done, new RegExp(item.statement), `${label}: sole explicit affirmative must be in done`);
    assert.doesNotMatch(unverified, new RegExp(item.statement), `${label}: sole explicit affirmative must not be unverified`);
  }
  const baseNegative = { id: 'D-STATUS-NEG', statement: 'DONE_ITEM_STATUS_NEGATIVE', verification: 'verified', evidence: validEvidence };
  const negativeExtras = [
    ['verified false', { verified: false }],
    ['verified string true is not boolean', { verified: 'true' }],
    ['verified zero', { verified: 0 }],
    ['verified null', { verified: null }],
    ['verified empty array', { verified: [] }],
    ['verified empty object', { verified: {} }],
    ['verification false', { verification: false }],
    ['verification null', { verification: null }],
    ['verification zero', { verification: 0 }],
    ['verification empty array', { verification: [] }],
    ['verification empty object', { verification: {} }],
    ['verification pending string', { verification: 'pending' }],
    ['verification non-whitelisted string', { verification: 'verified-ish' }],
    ['status failed', { status: 'failed' }],
    ['status claimed', { status: 'claimed' }],
    ['status unknown', { status: 'unknown' }],
    ['status pending', { status: 'pending' }],
    ['status false', { status: false }],
    ['status null', { status: null }],
    ['verification_status failed', { verification_status: 'failed' }],
    ['verification_status claimed', { verification_status: 'claimed' }],
    ['verificationStatus false', { verificationStatus: false }],
    ['verificationState unknown', { verificationState: 'unknown' }],
    ['verification_state claimed', { verification_state: 'claimed' }],
    ['verify false', { verify: false }],
    ['state failed', { state: 'failed' }],
    ['result failed', { result: 'failed' }],
    ['result false', { result: false }],
    ['nested verification verified false', { verification: { status: 'verified', verified: false } }],
    ['nested verification string true is not boolean', { verification: { verified: 'true' } }],
    ['nested verification status failed with verified true', { verification: { status: 'failed', verified: true } }],
    ['nested verification status verified with verified false', { verification: { status: 'verified', verified: false } }],
    ['nested verification unrecognized affirmative-looking field', { verification: { detail: 'verified' } }],
  ];
  for (const [label, extra] of negativeExtras) {
    const { done, unverified } = render({ ...baseNegative, ...extra });
    assert.equal(done, '尚无已验证完成。', `${label}: item must not enter done`);
    assert.match(unverified, /DONE_ITEM_STATUS_NEGATIVE/, `${label}: item must be reported under unverified`);
    assert.doesNotMatch(unverified, /- \[verified 但无可用证据，不计完成\] DONE_ITEM_STATUS_NEGATIVE/, `${label}: a present denial/malformed alias must dominate missing-evidence classification`);
  }
  // Evidence remains fail-closed even when the item itself is explicitly verified.
  const { done, unverified } = render({ ...basePositive, evidence: [{ id: 'ev-item-neg', verified: false }] });
  assert.equal(done, '尚无已验证完成。');
  assert.match(unverified, /- \[verified 但无可用证据，不计完成\] DONE_ITEM_STATUS_POSITIVE/);
});
test('CARD-PURITY module has only deterministic built-in crypto dependency and no clock/random/I/O', () => {
  const source = readFileSync(new URL('../continuity/card.js', import.meta.url), 'utf8');
  const imports = source.split('\n').filter((line) => /^\s*import\s/.test(line));
  assert.deepEqual(imports, ["import { createHash } from 'node:crypto';" ]);
  for (const forbidden of [/Math\.random/, /\bDate\b/, /performance\.now/, /randomUUID/, /randomBytes/, /node:fs/, /node:sqlite/, /node:child_process/, /\bprocess\./, /\bconsole\./, /\bfetch\s*\(/]) {
    assert.doesNotMatch(source, forbidden);
  }
});
