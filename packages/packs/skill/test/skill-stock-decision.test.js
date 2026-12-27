import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildInventory } from '../../../../scripts/m72/skill-stock-inventory.mjs';
import {
  STOCK_DECISION_SCHEMA, validateSkillDecision, buildDecisionTemplate, decisionLedgerDigest,
  normalizeDecisionLedger, planStockDecisions, sourceSuggestionFor, RETIRE_SUGGESTIONS, NEEDS_REWRITE_SUGGESTIONS,
} from '../../../../scripts/m72/skill-stock-core.mjs';
import {
  buildDecisionLedgerTemplate, serializeDecisionLedger, parseDecisionLedger, validateDecisionLedger,
  sealDecisionLedger, readDecisionText,
} from '../../../../scripts/m72/skill-stock-decisions.mjs';

const sha = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');
function makeInventory() {
  const rawRows = [];
  for (let n = 1; n <= 20; n += 1) {
    const title = 'stock-skill-' + n;
    rawRows.push({
      id: 'dec-id-' + String(n).padStart(2, '0'),
      title,
      description: 'desc ' + n,
      whenToUse: 'when ' + n,
      files: [{ path: 'SKILL.md', sha256: sha('body ' + n), size: 10 }],
      tags: ['seed'],
      revHash: sha('rev ' + n),
      state: 'draft',
      schemaVersion: 1,
      revision: 1,
      createdAt: '2026-12-23T16:' + String(10 + n).padStart(2, '0') + ':00.000Z',
      actor: 'skill-pack',
      reason: null,
    });
  }
  return buildInventory(rawRows);
}
const META = (inv) => ({ schema: STOCK_DECISION_SCHEMA, inventorySha256: inv.ledgerSha256, total: 20 });
function filled(row, action, extra = {}) {
  return {
    seq: row.n,
    n: row.n,
    nodeId: row.nodeId,
    revHash: row.revHash,
    contentHash: row.contentHash,
    expectedRevision: row.revision,
    action,
    reason: 'user reviewed and decided',
    decidedBy: 'reviewer-alice',
    decidedAt: '2026-12-27T10:00:00.000Z',
    sourceSuggestion: row.sourceSuggestion,
    ...(action === 'needs-rewrite' ? { tags: ['needs-rewrite'] } : {}),
    ...extra,
  };
}
function linesWith(inv, decide) {
  const lines = [META(inv)];
  for (const row of inv.rows) lines.push(decide(row));
  return lines;
}

test('b3-dec-1 every final action is one of retire / needs-rewrite / defer only', () => {
  const inv = makeInventory();
  const lines = linesWith(inv, (row) => filled(row, row.n % 3 === 0 ? 'retire' : (row.n % 3 === 1 ? 'needs-rewrite' : 'defer')));
  const plan = planStockDecisions(inv, lines);
  assert.equal(plan.total, 20);
  assert.equal(plan.undecided, 0);
  assert.equal(plan.planned, 13);
  assert.equal(plan.deferred, 7);
  assert.equal(plan.decided, 20);
  assert.equal(plan.items.filter((item) => item.action === 'retire').length, 6);
  assert.equal(plan.items.filter((item) => item.action === 'needs-rewrite').length, 7);
  assert.equal(plan.items.filter((item) => item.action === 'defer').length, 7);
  const row = inv.rows[0];
  assert.ok(validateSkillDecision(filled(row, 'approve'), inv).some((error) => /action must be retire/.test(error)));
  assert.ok(validateSkillDecision(filled(row, 'activate'), inv).some((error) => /action must be retire/.test(error)));
  assert.ok(validateSkillDecision(filled(row, 'publish'), inv).some((error) => /action must be retire/.test(error)));
  assert.throws(() => planStockDecisions(inv, [META(inv), filled(row, 'approve')]), /action must be retire/);
});

test('b3-dec-2 approve / activate / confirm style fields are rejected', () => {
  const inv = makeInventory();
  const row = inv.rows[1];
  const base = filled(row, 'retire');
  for (const field of ['approve', 'active', 'activate', 'confirm', 'tier', 'weight', 'stability', 'publish', 'force', 'reviewer']) {
    const errors = validateSkillDecision({ ...base, [field]: true }, inv);
    assert.ok(errors.some((error) => error === 'field is not allowed: ' + field), 'field ' + field);
  }
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...base, approve: true }]), /field is not allowed: approve/);
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...base, activate: true }]), /field is not allowed: activate/);
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...base, confirm: true }]), /field is not allowed: confirm/);
});

test('b3-dec-3 13 retire / 7 needs-rewrite suggestions stay read-only and never become decisions', () => {
  const inv = makeInventory();
  assert.equal(RETIRE_SUGGESTIONS.length, 13);
  assert.equal(NEEDS_REWRITE_SUGGESTIONS.length, 7);
  assert.equal(inv.rows.filter((row) => row.sourceSuggestion === 'retire').length, 13);
  assert.equal(inv.rows.filter((row) => row.sourceSuggestion === 'needs-rewrite').length, 7);
  assert.ok(inv.rows.every((row) => row.sourceSuggestion !== 'active'));
  const template = buildDecisionLedgerTemplate(inv);
  assert.equal(template.length, 21);
  assert.equal(template[0].schema, STOCK_DECISION_SCHEMA);
  assert.equal(template.slice(1).filter((row) => row.sourceSuggestion === 'retire').length, 13);
  assert.equal(template.slice(1).filter((row) => row.sourceSuggestion === 'needs-rewrite').length, 7);
  assert.ok(template.slice(1).every((row) => row.action === null));
  const plan = planStockDecisions(inv, template);
  assert.equal(plan.undecided, 20);
  assert.equal(plan.planned, 0);
  assert.equal(plan.decided, 0);
  const tampered = filled(inv.rows[0], 'defer', { sourceSuggestion: 'active' });
  assert.ok(validateSkillDecision(tampered, inv).some((error) => /sourceSuggestion is read-only/.test(error)));
  const changed = filled(inv.rows[0], 'retire', { sourceSuggestion: 'retire' });
  assert.ok(validateSkillDecision(changed, inv).some((error) => /sourceSuggestion is read-only/.test(error)));
  assert.equal(sourceSuggestionFor(1), 'needs-rewrite');
  assert.equal(sourceSuggestionFor(12), 'retire');
});

test('b3-dec-4 default ledger is fully undecided and partial decisions stay explicit', () => {
  const inv = makeInventory();
  const template = buildDecisionLedgerTemplate(inv);
  for (const row of template.slice(1)) {
    assert.equal(row.action, null);
    assert.equal(row.reason, null);
    assert.equal(row.decidedBy, null);
    assert.equal(row.decidedAt, null);
    assert.deepEqual(validateSkillDecision(row, inv), []);
  }
  const plan = planStockDecisions(inv, template);
  assert.ok(plan.items.every((item) => item.status === 'undecided' && item.action === null && item.decisionSeq === null));
  const onlyMeta = planStockDecisions(inv, [META(inv)]);
  assert.equal(onlyMeta.undecided, 20);
  assert.equal(onlyMeta.planned, 0);
  const partial = [META(inv), filled(inv.rows[4], 'retire')];
  const partialPlan = planStockDecisions(inv, partial);
  assert.equal(partialPlan.undecided, 19);
  assert.equal(partialPlan.planned, 1);
  assert.equal(partialPlan.items[4].status, 'planned');
  assert.equal(partialPlan.items[0].status, 'undecided');
});

test('b3-dec-5 needs-rewrite requires a reason and exactly one needs-rewrite tag', () => {
  const inv = makeInventory();
  const row = inv.rows[2];
  const good = filled(row, 'needs-rewrite');
  assert.deepEqual(validateSkillDecision(good, inv), []);
  const plan = planStockDecisions(inv, [META(inv), good]);
  assert.equal(plan.items[2].status, 'planned');
  assert.deepEqual(plan.items[2].tags, ['needs-rewrite']);
  assert.ok(validateSkillDecision({ ...good, reason: '' }, inv).includes('reason required'));
  assert.ok(validateSkillDecision({ ...good, tags: undefined }, inv).some((error) => /tags must be exactly/.test(error)));
  assert.ok(validateSkillDecision({ ...good, tags: ['other'] }, inv).some((error) => /tags must be exactly/.test(error)));
  assert.ok(validateSkillDecision({ ...good, tags: ['needs-rewrite', 'extra'] }, inv).some((error) => /tags must be exactly/.test(error)));
  assert.ok(validateSkillDecision({ ...filled(row, 'retire'), tags: ['needs-rewrite'] }, inv).includes('retire does not accept tags'));
  assert.ok(validateSkillDecision({ ...filled(row, 'defer'), tags: ['needs-rewrite'] }, inv).includes('defer does not accept tags'));
  assert.ok(validateSkillDecision({ ...filled(row, 'defer'), reason: '' }, inv).includes('reason required'));
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...good, tags: ['needs-rewrite', 'extra'] }]), /tags must be exactly/);
});

test('b3-dec-6 hash mismatch, missing reason and wrong revision are rejected', () => {
  const inv = makeInventory();
  const row = inv.rows[3];
  const base = filled(row, 'retire');
  assert.ok(validateSkillDecision({ ...base, contentHash: 'f'.repeat(64) }, inv).includes('contentHash does not match inventory'));
  assert.ok(validateSkillDecision({ ...base, revHash: 'e'.repeat(64) }, inv).includes('revHash does not match inventory'));
  assert.ok(validateSkillDecision({ ...base, nodeId: 'wrong-node' }, inv).includes('nodeId does not match inventory'));
  assert.ok(validateSkillDecision({ ...base, expectedRevision: row.revision + 1 }, inv).some((error) => /expectedRevision must equal/.test(error)));
  assert.ok(validateSkillDecision({ ...base, reason: '   ' }, inv).includes('reason required'));
  assert.ok(validateSkillDecision({ ...base, decidedBy: '' }, inv).includes('decidedBy required'));
  assert.ok(validateSkillDecision({ ...base, decidedAt: 'not-a-date' }, inv).some((error) => /decidedAt must be/.test(error)));
  assert.ok(validateSkillDecision({ ...base, action: 'retire', decidedAt: undefined }, inv).some((error) => /decidedAt must be/.test(error)));
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...base, contentHash: 'f'.repeat(64) }]), /contentHash does not match inventory/);
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...base, reason: '' }]), /reason required/);
  assert.throws(() => planStockDecisions(inv, [META(inv), { ...base, expectedRevision: 99 }]), /expectedRevision must equal/);
  const report = validateDecisionLedger([META(inv), { ...base, revHash: 'bad' }], inv);
  assert.equal(report.valid, false);
  assert.match(report.errors[0], /revHash does not match inventory/);
});

test('b3-dec-7 duplicate n without a revisesSeq link is rejected while append-only revisions work', () => {
  const inv = makeInventory();
  const row = inv.rows[0];
  const first = filled(row, 'retire', { seq: 1 });
  const duplicate = filled(row, 'defer', { seq: 2 });
  assert.throws(() => planStockDecisions(inv, [META(inv), first, duplicate]), /duplicate decision for n=1 without revisesSeq/);
  assert.throws(() => planStockDecisions(inv, [META(inv), first, { ...duplicate, seq: 1, revisesSeq: 1 }]), /invalid\/duplicate seq/);
  const revised = filled(row, 'defer', { seq: 21, revisesSeq: 1 });
  const plan = planStockDecisions(inv, [META(inv), first, revised]);
  assert.equal(plan.items[0].action, 'defer');
  assert.equal(plan.items[0].status, 'deferred');
  assert.equal(plan.items[0].decisionSeq, 21);
  const revisedAgain = filled(row, 'needs-rewrite', { seq: 22, revisesSeq: 21 });
  const planAgain = planStockDecisions(inv, [META(inv), first, revised, revisedAgain]);
  assert.equal(planAgain.items[0].action, 'needs-rewrite');
  assert.equal(planAgain.items[0].decisionSeq, 22);
  assert.throws(() => planStockDecisions(inv, [META(inv), first, filled(row, 'defer', { seq: 21, revisesSeq: 99 })]), /revisesSeq must reference an earlier seq/);
  assert.throws(() => planStockDecisions(inv, [META(inv), first, filled(inv.rows[1], 'defer', { seq: 21, revisesSeq: 1 })]), /revisesSeq must reference an earlier decision for the same n/);
  assert.throws(() => planStockDecisions(inv, [META(inv), filled(row, 'defer', { seq: 1, revisesSeq: 1 })]), /revisesSeq must reference an earlier seq/);
});

test('b3-dec-8 no row can batch-inherit a decision from another row or an automated actor', () => {
  const inv = makeInventory();
  const template = buildDecisionLedgerTemplate(inv);
  assert.ok(template.slice(1).every((row) => row.decidedBy === null && row.decidedAt === null && row.reason === null));
  const row = inv.rows[0];
  for (const actor of ['auto', 'automatic', 'batch', 'all', '--all', 'system', 'script', 'suggestion', 'Auto', 'BATCH']) {
    assert.ok(validateSkillDecision(filled(row, 'retire', { decidedBy: actor }), inv).some((error) => /decidedBy cannot be an automated/.test(error)), actor);
  }
  const partial = [META(inv), filled(inv.rows[0], 'retire')];
  const plan = planStockDecisions(inv, partial);
  assert.equal(plan.items[0].action, 'retire');
  for (let i = 1; i < 20; i += 1) {
    assert.equal(plan.items[i].status, 'undecided');
    assert.equal(plan.items[i].action, null);
    assert.equal(plan.items[i].decisionSeq, null);
  }
  assert.equal(plan.decided, 1);
  assert.equal(plan.undecided, 19);
});

test('b3-dec-9 decision ledger digest seals the reviewed revision and detects any change', () => {
  const inv = makeInventory();
  const decisions = inv.rows.slice(0, 3).map((row) => filled(row, 'defer'));
  const digest = decisionLedgerDigest(decisions);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(decisionLedgerDigest(decisions.map((row) => ({ ...row }))), digest);
  assert.notEqual(decisionLedgerDigest([{ ...decisions[0], action: 'retire' }, decisions[1], decisions[2]]), digest);
  assert.notEqual(decisionLedgerDigest([{ ...decisions[0], expectedRevision: 99 }, decisions[1], decisions[2]]), digest);
  const lines = [META(inv), ...decisions];
  const sealed = sealDecisionLedger(lines);
  assert.equal(sealed[0].decisionsSha256, digest);
  assert.equal(lines[0].decisionsSha256, undefined, 'sealing returns a copy');
  const ledger = normalizeDecisionLedger(sealed, inv);
  assert.equal(ledger.digest, digest);
  assert.equal(ledger.meta.decisionsSha256, digest);
  const tampered = sealed.map((line) => ({ ...line }));
  tampered[1].reason = 'changed after review';
  assert.throws(() => normalizeDecisionLedger(tampered, inv), /decision ledger digest mismatch/);
  const wrongDigest = [META(inv), ...decisions];
  wrongDigest[0].decisionsSha256 = '0'.repeat(64);
  assert.throws(() => normalizeDecisionLedger(wrongDigest, inv), /decision ledger digest mismatch/);
  assert.throws(() => normalizeDecisionLedger([{ ...META(inv), inventorySha256: 'bad' }, ...decisions], inv), /inventorySha256 mismatch/);
});

test('b3-dec-10 ledger is session-independent and needs-rewrite cannot target a non-draft skill', () => {
  const inv = makeInventory();
  const row = inv.rows[0];
  for (const field of ['sessionId', 'thisSession', 'this-session']) {
    assert.ok(validateSkillDecision({ ...filled(row, 'retire'), [field]: 'session-1' }, inv).includes('field is not allowed: ' + field), field);
  }
  assert.ok(validateSkillDecision({ ...filled(row, 'retire'), reason: 'decided in session A' }, inv).length === 0);
  assert.ok(validateSkillDecision({ ...filled(row, 'retire'), reason: 'decided in session B', decidedAt: '2026-12-28T11:22:33.000Z' }, inv).length === 0);
  const raw = inv.rows.map((entry) => ({
    id: entry.nodeId, title: entry.title, description: entry.description, whenToUse: entry.whenToUse,
    files: entry.files, tags: entry.tags, revHash: entry.revHash, state: 'draft', schemaVersion: 1, revision: entry.revision,
    createdAt: entry.createdAt, actor: entry.actor, reason: entry.reason,
  }));
  raw[0].state = 'active';
  const withActive = buildInventory(raw);
  const activeRow = withActive.rows[0];
  assert.ok(validateSkillDecision(filled(activeRow, 'needs-rewrite'), withActive).some((error) => /needs-rewrite cannot target a non-draft skill/.test(error)));
  const plan = planStockDecisions(withActive, [META(withActive), filled(activeRow, 'defer'), filled(withActive.rows[1], 'retire')]);
  assert.equal(plan.items[0].status, 'blocked');
  assert.equal(plan.items[0].blockedReason, 'skill state is active, not draft');
  assert.equal(plan.items[1].status, 'planned');
  const parsed = parseDecisionLedger(serializeDecisionLedger([META(inv), filled(row, 'retire')]), inv);
  assert.equal(parsed.decisions.length, 1);
  assert.throws(() => readDecisionText('{bad', inv), /decision ledger invalid/);
});
