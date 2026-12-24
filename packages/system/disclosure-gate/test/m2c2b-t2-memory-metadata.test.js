// plan: M2c-2b T2 memory metadata title + one-line summary without body leakage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DisclosureGate, DisclosureGateError } from '../src/index.js';

function makeGate({ text, theme = null, t3MaxChars = 4000 } = {}) {
  let enabled = true;
  let memoryPack = true;
  let searches = 0;
  let listNodesCalls = 0;
  const node = Object.freeze({
    id: 'memory:1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', revision: 1,
    data: Object.freeze({ text, ...(theme === null ? {} : { theme }) }),
  });
  const calls = { searches: () => searches, listNodesCalls: () => listNodesCalls };
  const gate = new DisclosureGate({
    switches: { isEnabled(id) { if (id === 'retrieval.disclosure') return enabled; if (id === 'memory.pack') return memoryPack; throw new Error('unexpected switch ' + id); } },
    graph: {
      getNode(id) { return id === node.id ? node : undefined; },
      listNodes() { listNodesCalls += 1; return [node]; },
    },
    index: { search() { searches += 1; return { status: 'ok', candidates: [{ nodeId: node.id, score: 1, reason: 'fixture' }] }; } },
    governance: { recordFeedback(input) { return { ...input }; } },
    contentFs: { dataRoot: 'memory-only' }, now: () => 5000, secret: 'm2c2b-metadata-secret', ttlMs: 500000, t3MaxChars,
  });
  return {
    gate, node, calls,
    disable() { enabled = false; },
    setMemoryPack(value) { memoryPack = value; },
  };
}
const metadataKeys = ['count', 'kind', 'summary', 'theme', 'title'];

test('T2 open/find memory metadata adds a bounded title and one-line summary derived from text', () => {
  const shortText = 'User drinks green tea';
  const short = makeGate({ text: shortText, theme: 'pref' });
  const t1 = short.gate.propose('tea');
  assert.equal(t1.tier, 1);
  const opened = short.gate.open({ ref: t1.refs[0] });
  assert.equal(opened.tier, 2);
  assert.deepEqual(opened.metadata, { kind: 'memory', theme: 'pref', count: 1, title: shortText, summary: shortText });
  assert.deepEqual(Object.keys(opened.metadata).sort(), metadataKeys);
  const found = short.gate.find('tea');
  assert.equal(found.tier, 2);
  assert.equal(found.status, 'ok');
  assert.deepEqual(found.results[0].metadata, opened.metadata);
  assert.deepEqual(Object.keys(found.results[0].metadata).sort(), metadataKeys);
});

test('T2 memory title/summary truncate long multiline text to 80/200 code points, collapse whitespace and never expose the tail body', () => {
  const head = '  Alpha\tbeta\n gamma   delta ';
  const longText = head + 'x'.repeat(220) + 'TAIL_BODY_SECRET_MARKER';
  const b = makeGate({ text: longText });
  const t1 = b.gate.propose('alpha');
  const opened = b.gate.open({ ref: t1.refs[0] });
  const meta = opened.metadata;
  assert.deepEqual(Object.keys(meta).sort(), metadataKeys);
  assert.equal(meta.title.endsWith('…'), true);
  assert.equal(meta.summary.endsWith('…'), true);
  assert.equal([...meta.title].length, 80);
  assert.equal([...meta.summary].length, 200);
  assert.equal(meta.title.includes('\n'), false);
  assert.equal(meta.summary.includes('\n'), false);
  const normalized = longText.replace(/\s+/gu, ' ').trim();
  assert.equal(meta.title, [...normalized].slice(0, 79).join('') + '…');
  assert.equal(meta.summary, [...normalized].slice(0, 199).join('') + '…');
  assert.equal(meta.title.startsWith('Alpha beta gamma delta '), true);
  assert.equal(meta.summary.startsWith('Alpha beta gamma delta '), true);
  assert.equal(JSON.stringify(meta).includes('TAIL_BODY_SECRET_MARKER'), false, 'text beyond the summary bound must not leak');
  assert.equal(JSON.stringify(meta).includes(longText.trim()), false, 'full memory body is not returned at T2');
  assert.equal(meta.text, undefined);
  const found = b.gate.find('alpha');
  assert.deepEqual(found.results[0].metadata, meta);
});

test('T2 change leaves T1 bytes, T3 full content, T3 budget, and status budgets unchanged; disabled switch has zero side effects', () => {
  const text = 'first line body token\nsecond line TAIL_BODY_SECRET_MARKER ' + 'y'.repeat(60);
  const b = makeGate({ text, t3MaxChars: 4000 });
  const statusBefore = { ...b.gate.status() };
  const t1 = b.gate.propose('first line');
  assert.equal(t1.tier, 1);
  assert.equal(t1.messages.length, 1);
  assert.equal(t1.messages[0].content.includes('first line'), false);
  assert.equal(t1.messages[0].content.includes('TAIL_BODY_SECRET_MARKER'), false);
  assert.equal(t1.messages[0].content, 'Engram retrieval references are available. Open one only if useful: ' + t1.refs[0]);
  assert.deepEqual({ ...b.gate.status() }, statusBefore);
  const opened = b.gate.open({ ref: t1.refs[0] });
  assert.equal(opened.tier, 2);
  assert.ok(opened.metadata.title.length > 0 && opened.metadata.summary.length > 0);
  const full = b.gate.read({ ref: t1.refs[0], full: true });
  assert.equal(full.tier, 3);
  assert.equal(full.content, text);
  assert.equal(full.content.includes('TAIL_BODY_SECRET_MARKER'), true);
  assert.deepEqual(full.sections, ['body']);
  assert.deepEqual({ ...b.gate.status() }, statusBefore);
  const small = makeGate({ text: 'z'.repeat(40), t3MaxChars: 20 });
  b.disable();
  b.disable();
  const searchesBefore = b.calls.searches();
  const listBefore = b.calls.listNodesCalls();
  assert.throws(() => b.gate.open({ ref: t1.refs[0] }), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_FEATURE_DISABLED');
  assert.throws(() => b.gate.find('first line'), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_FEATURE_DISABLED');
  assert.throws(() => b.gate.propose('first line'), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_FEATURE_DISABLED');
  assert.equal(b.calls.searches(), searchesBefore, 'disabled gate must not search the index');
  assert.equal(b.calls.listNodesCalls(), listBefore, 'disabled gate must not compute metadata/count');
});

test('T3 budget still rejects oversized memory content instead of returning a truncated body', () => {
  const b = makeGate({ text: 'z'.repeat(40), t3MaxChars: 20 });
  const t1 = b.gate.propose('zzz');
  const opened = b.gate.open({ ref: t1.refs[0] });
  assert.equal(opened.metadata.summary.length <= 200, true);
  assert.throws(() => b.gate.read({ ref: t1.refs[0], full: true }), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_BUDGET_EXCEEDED');
});
