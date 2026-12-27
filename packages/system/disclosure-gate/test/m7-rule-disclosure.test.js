// M7 S2a: rule.directive is a first-class on-demand material. T1 carries only reference tokens,
// T2 exposes bounded metadata (including active-rule count), and T3 returns the stored rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DisclosureGate, DisclosureGateError, DISCLOSURE_SUPPORTED_TYPES } from '../src/index.js';

const NOW = Date.parse('2026-12-26T00:00:00.000Z');
const collapse = (value) => value.replace(/\s+/gu, ' ').trim();
function excerpt(value, max) {
  const chars = [...collapse(value)];
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('') + '…';
}
const nodeIdOfRef = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).n;

function makeRuleWorld(t, { t1MaxRefs = 10 } = {}) {
  let enabled = true;
  let rulePack = true;
  const calls = { search: 0, listNodes: 0 };
  const r1Text = 'Rule alpha\tbeta rulezanzibar ' + 'x'.repeat(220) + ' RULE_TAIL_SECRET';
  const nodes = Object.freeze([
    Object.freeze({ id: 'rule:active-one', typeId: 'rule.directive', schemaVersion: 1, state: 'active', revision: 1,
      data: Object.freeze({ title: 'Authored rule title is metadata text only', text: r1Text, scope: 'project', environment: 'production', conditional: false }) }),
    Object.freeze({ id: 'rule:active-two', typeId: 'rule.directive', schemaVersion: 1, state: 'active', revision: 2,
      data: Object.freeze({ title: 'Second rule', text: 'Second ordinary rule with rulebravo token.', scope: 'project', environment: 'production' }) }),
    Object.freeze({ id: 'rule:active-v2', typeId: 'rule.directive', schemaVersion: 2, state: 'active', revision: 1,
      data: Object.freeze({ title: 'Confirmed v2 rule', text: 'V2 FULL BODY rulezanzibar must use the unified resolver T3 path.', scope: 'project', environment: 'production', recall: { positions: ['topic-hit'], text: 'rulezanzibar topic trigger' } }) }),
    Object.freeze({ id: 'rule:draft-conditional', typeId: 'rule.directive', schemaVersion: 1, state: 'draft', revision: 1,
      data: Object.freeze({ title: 'Conditional draft', text: 'Rule conditional draftonlytoken requires review.', scope: 'project', conditional: true }) }),
    Object.freeze({ id: 'rule:future-active', typeId: 'rule.directive', schemaVersion: 1, state: 'active', revision: 1,
      data: Object.freeze({ title: 'Future rule', text: 'Rule futureonlytoken is not yet valid.', scope: 'project', validFrom: '2030-01-01T00:00:00Z' }) }),
    Object.freeze({ id: 'rule:retired', typeId: 'rule.directive', schemaVersion: 1, state: 'retired', revision: 2,
      data: Object.freeze({ title: 'Retired rule', text: 'Rule retiredonlytoken is gone.', scope: 'project' }) }),
  ]);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const gate = new DisclosureGate({
    switches: {
      isEnabled(id) {
        if (id === 'retrieval.disclosure') return enabled;
        if (id === 'rule.pack') return rulePack;
        throw new Error('unexpected switch ' + id);
      },
    },
    graph: {
      getNode(id) { return byId.get(id); },
      listNodes(query = {}) {
        calls.listNodes += 1;
        return nodes.filter((node) => (query.typeId === undefined || node.typeId === query.typeId)
          && (query.state === undefined || node.state === query.state));
      },
    },
    index: {
      // Deliberately return every matching node regardless of state or pack switch: disclosure
      // must apply its own usable-node and pack gates, never trust the index to have done so.
      search(query) {
        calls.search += 1;
        assert.equal(typeof query === 'string' && query.length > 0, true);
        const q = String(query).toLowerCase();
        return { status: 'ok', candidates: nodes.filter((node) => node.typeId === 'rule.directive' && node.data.text.toLowerCase().includes(q)).map((node) => ({ nodeId: node.id, score: 1, reason: 'fixture' })) };
      },
      searchLexical(query) { return nodes.filter((node) => node.typeId === 'rule.directive' && (node.data.text + ' ' + (node.data.recall?.text ?? '')).toLowerCase().includes(String(query).toLowerCase())).map((node) => ({ nodeId: node.id, score: 1 })); },
      searchSemantic(query) { return { status: 'ok', candidates: this.searchLexical(query) }; },
      semanticStep({ compute }) { return { status: 'ok', result: compute({ latestUserIntent: 'rulezanzibar' }) }; },
    },
    governance: { recordFeedback(input) { return { ...input }; } },
    contentFs: { dataRoot: 'memory-only' },
    now: () => NOW, secret: 'm7-s2a-rule-disclosure-secret', ttlMs: 500000, t1MaxRefs,
  });
  return {
    gate, calls, nodes, r1: nodes[0], r2: nodes[1],
    setRulePack(value) { rulePack = value; },
    disable() { enabled = false; },
  };
}

test('rule.directive is supported as materialKind rule and follows T1 refs -> T2 metadata -> T3 original text', () => {
  assert.deepEqual([...DISCLOSURE_SUPPORTED_TYPES], ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive']);
  const world = makeRuleWorld(test);
  const { gate, r1 } = world;
  const t1 = gate.propose('rulezanzibar');
  assert.equal(t1.tier, 1);
  assert.equal(t1.injected, true);
  assert.equal(t1.refs.length, 1);
  assert.equal(nodeIdOfRef(t1.refs[0]), r1.id);
  assert.equal(t1.messages.length, 1);
  assert.equal(t1.messages[0].role, 'user');
  assert.equal(t1.messages[0].channel, 'source');
  assert.equal(t1.messages[0].content.includes('RULE_TAIL_SECRET'), false, 'T1 has no body content');
  assert.equal(t1.messages[0].content.includes('Authored rule title'), false, 'T1 has no title metadata');
  assert.equal(t1.messages[0].content.includes('rule:active-one'), false, 'T1 has no raw node id');

  const opened = gate.open({ ref: t1.refs[0] });
  assert.equal(opened.tier, 2);
  assert.equal(opened.kind, 'rule');
  assert.equal(opened.ref, t1.refs[0]);
  assert.deepEqual(opened.metadata, {
    kind: 'rule', count: 2, title: excerpt(r1.data.text, 80), summary: excerpt(r1.data.text, 200),
  });
  assert.deepEqual(Object.keys(opened.metadata).sort(), ['count', 'kind', 'summary', 'title']);
  assert.equal(opened.metadata.title.length <= 80, true);
  assert.equal(opened.metadata.summary.length <= 200, true);
  assert.equal(opened.metadata.title.includes('…'), true);
  assert.equal(opened.metadata.summary.includes('…'), true);
  assert.equal(JSON.stringify(opened.metadata).includes('RULE_TAIL_SECRET'), false, 'T2 summary never exposes the truncated tail');
  assert.equal(JSON.stringify(opened.metadata).includes('conditional'), false, 'gate-only conditional flag is not T2 metadata');
  assert.equal(Object.hasOwn(opened.metadata, 'theme'), false, 'rule metadata never falls through to a skill/theme shape');

  const found = gate.find('rulezanzibar');
  assert.equal(found.tier, 2);
  assert.equal(found.status, 'ok');
  assert.equal(found.results.length, 1);
  assert.equal(found.results[0].kind, 'rule');
  assert.deepEqual(found.results[0].metadata, opened.metadata);
  assert.equal(nodeIdOfRef(found.results[0].ref), r1.id);

  const full = gate.read({ ref: t1.refs[0], full: true });
  assert.equal(full.tier, 3);
  assert.equal(full.kind, 'rule');
  assert.equal(full.content, r1.data.text);
  assert.equal(full.title, r1.data.title);
  assert.deepEqual(full.sections, ['body']);
  assert.equal(full.truncated, false);
  const body = gate.read({ ref: t1.refs[0], sections: ['body'] });
  assert.equal(body.content, r1.data.text);
  assert.equal(world.calls.search > 0, true);
});

test('rule recall selects only active usable rules, counts active rule.directive only, and rule.pack revokes access', () => {
  const world = makeRuleWorld(test);
  const { gate, r1, r2 } = world;
  for (const hiddenToken of ['draftonlytoken', 'futureonlytoken', 'retiredonlytoken']) {
    const hidden = gate.propose(hiddenToken);
    assert.equal(hidden.tier, 0, hiddenToken);
    assert.equal(hidden.injected, false, hiddenToken);
    assert.deepEqual(hidden.refs, [], hiddenToken);
    assert.equal(gate.find(hiddenToken).results.length, 0, hiddenToken);
  }
  const all = gate.find('rule');
  assert.equal(all.status, 'ok');
  assert.deepEqual(all.results.map((item) => nodeIdOfRef(item.ref)).sort(), [r1.id, r2.id].sort(), 'draft, future and retired rules are not recallable');
  for (const item of all.results) assert.equal(item.kind, 'rule');
  const proposed = gate.propose({ query: 'rule', limit: 10 });
  assert.equal(proposed.tier, 1);
  assert.deepEqual(proposed.refs.map(nodeIdOfRef).sort(), [r1.id, r2.id].sort());

  const legacyProposal = gate.propose('rulezanzibar');
  const token = legacyProposal.refs[0];
  assert.ok(token);
  assert.equal(nodeIdOfRef(token), r1.id, 'legacy T1 still chooses the @1 rule, not @2');
  assert.equal(legacyProposal.messages[0].content.includes('V2 FULL BODY'), false, 'legacy T1 never carried the @2 body');
  const audit = { sessionId: 'm7-legacy-session', turnId: 'rule-v2-turn', contextEpoch: 'epoch-a3' };
  const ruleT3 = gate.resolveRuleRecall(audit, { position: 'topic-hit', snapshot: { latestUserIntent: 'rulezanzibar' }, visible: { status: 'available', messages: [] } });
  assert.equal(ruleT3.injected, true);
  assert.equal(ruleT3.messages.length, 1);
  assert.equal(ruleT3.items[0].ruleId, 'rule:active-v2');
  assert.equal(ruleT3.items[0].action, 'first-inject');
  assert.equal(ruleT3.messages[0].content.includes('V2 FULL BODY rulezanzibar must use the unified resolver T3 path.'), true, 'only the unified resolver emits the confirmed @2 full text');
  world.setRulePack(false);
  const pausedByPack = gate.propose('rulezanzibar');
  assert.equal(pausedByPack.tier, 0);
  assert.deepEqual(pausedByPack.refs, []);
  assert.deepEqual(gate.find('rulezanzibar').results, []);
  assert.throws(() => gate.open({ ref: token }), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_REF_REVOKED');
  assert.throws(() => gate.read({ ref: token, full: true }), (error) => error instanceof DisclosureGateError && error.code === 'DISCLOSURE_REF_REVOKED');
});
