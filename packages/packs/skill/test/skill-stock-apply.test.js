import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { SKILL_PACK_SERVICE, skillPackPlugin, parseSkillMarkdown } from '../src/index.js';
import { inventoryFromDatabase, sha256File, statSignature } from '../../../../scripts/m72/skill-stock-inventory.mjs';
import { STOCK_DECISION_SCHEMA, STOCK_APPLY_SCHEMA } from '../../../../scripts/m72/skill-stock-core.mjs';
import {
  makeClone, applyStockDecisions, WORK_ROOT, verifyReceiptChain, readReceiptChain,
} from '../../../../scripts/m72/skill-stock-apply.mjs';

async function bootSkill(root) {
  const kernel = createKernel();
  const sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root }); await sqlite.whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  return { kernel, pack: kernel.ctx.get(SKILL_PACK_SERVICE), async dispose() { try { await kernel.dispose(); } catch {} } };
}

function contentUrl(root, nodeId, revHash, name = 'SKILL.md') {
  return path.join(root, 'content', 'skills', nodeId, revHash, ...name.split('/'));
}

async function makeSource(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'b3src-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const rt = await bootSkill(root);
  const ids = [];
  for (let i = 1; i <= 20; i += 1) {
    const name = 'stock-skill-' + String(i).padStart(2, '0');
    const withScripts = i === 3 || i === 5;
    const node = rt.pack.draft({
      name,
      description: 'Fixture stock skill ' + i,
      whenToUse: 'When testing stock skill ' + i,
      tags: ['seed'],
      body: 'Original body ' + i + '.\nSecond line ' + i + '.\n',
      ...(withScripts ? { scripts: [{ path: 'scripts/check.mjs', content: 'export const checked = ' + i + ';\n' }] } : {}),
    });
    ids.push(node.id);
  }
  let activeId = null;
  if (options.activeExtra) {
    const active = rt.pack.draft({ name: 'active extra skill', description: 'Must never be modified', whenToUse: 'Always', tags: ['keep'], body: 'Active body stays.\n' });
    rt.pack.activate({ nodeId: active.id, expectedRevision: active.revision, reviewer: 'fixture-reviewer' });
    activeId = active.id;
  }
  await rt.dispose();
  const db = new DatabaseSync(path.join(root, 'engram.db'));
  try {
    for (let i = 0; i < ids.length; i += 1) {
      const ts = new Date(Date.UTC(2026, 11, 23, 16, 0, 0) + i * 60000).toISOString();
      db.prepare('UPDATE gam_nodes SET created_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, ids[i]);
      db.prepare('UPDATE gam_node_revisions SET created_at = ? WHERE node_id = ?').run(ts, ids[i]);
    }
  } finally { db.close(); }
  const sourceDb = path.join(root, 'engram.db');
  const inventory = inventoryFromDatabase(sourceDb);
  assert.equal(inventory.rows.length, 20);
  return { root, sourceDb, ids, activeId, inventory };
}

function makeWork(t, label) {
  fs.mkdirSync(WORK_ROOT, { recursive: true });
  const work = fs.mkdtempSync(path.join(WORK_ROOT, 'b3-' + label + '-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return { work, clone: path.join(work, 'engram.db') };
}

function decisionFor(row, action, seq, extra = {}) {
  return {
    seq,
    n: row.n,
    nodeId: row.nodeId,
    revHash: row.revHash,
    contentHash: row.contentHash,
    expectedRevision: row.revision,
    action,
    reason: 'user decided ' + action + ' for #' + row.n,
    decidedBy: 'tester',
    decidedAt: '2026-12-27T00:00:00.000Z',
    sourceSuggestion: row.sourceSuggestion,
    ...(action === 'needs-rewrite' ? { tags: ['needs-rewrite'] } : {}),
    ...extra,
  };
}

function ledgerFor(inv, entries) {
  const lines = [{ schema: STOCK_DECISION_SCHEMA, inventorySha256: inv.ledgerSha256, total: 20 }];
  let seq = 0;
  for (const entry of entries) {
    seq += 1;
    const row = inv.rows[entry.n - 1];
    lines.push(decisionFor(row, entry.action, seq, entry.extra ?? {}));
  }
  return lines;
}

function readSkill(dbPath, nodeId) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const node = db.prepare('SELECT state, revision FROM gam_nodes WHERE id = ?').get(nodeId);
    const rev = db.prepare('SELECT data_json, actor, reason FROM gam_node_revisions WHERE node_id = ? AND revision = ?').get(nodeId, node.revision);
    return { state: node.state, revision: node.revision, data: JSON.parse(rev.data_json), actor: rev.actor, reason: rev.reason };
  } finally { db.close(); }
}
function revisionRows(dbPath, nodeId) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT revision, data_json, actor, reason FROM gam_node_revisions WHERE node_id = ? ORDER BY revision').all(nodeId).map((row) => ({ ...row, data: JSON.parse(row.data_json) }));
  } finally { db.close(); }
}
function countQuery(dbPath, sql, ...params) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return Number(db.prepare(sql).get(...params).n); } finally { db.close(); }
}
function listContentFiles(root) {
  const files = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(path.relative(root, full));
    }
  }
  walk(path.join(root, 'content'));
  return files.sort();
}

test('b3-app-1 clone snapshot leaves source hash/size/mtime unchanged and matches source counts', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a1');
  const before = statSignature(src.sourceDb);
  const made = makeClone(src.sourceDb, clone, work);
  const after = statSignature(src.sourceDb);
  assert.deepEqual(after, before);
  assert.match(made.cloneHash, /^[0-9a-f]{64}$/);
  assert.equal(made.cloneIntegrity, 'ok');
  assert.equal(made.sourceHash, before.sha256);
  assert.equal(made.contentCopied, true);
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM gam_nodes'), countQuery(src.sourceDb, 'SELECT COUNT(*) AS n FROM gam_nodes'));
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM gam_node_revisions'), countQuery(src.sourceDb, 'SELECT COUNT(*) AS n FROM gam_node_revisions'));
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = ? AND state = ?', 'skill.entry', 'draft'), 20);
  const invClone = inventoryFromDatabase(clone);
  assert.equal(invClone.rows[0].nodeId, src.inventory.rows[0].nodeId);
  assert.equal(invClone.rows[19].nodeId, src.inventory.rows[19].nodeId);
  const db = new DatabaseSync(clone, { readOnly: true });
  try { assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); } finally { db.close(); }
});

test('b3-app-2 retire only moves draft to retired and preserves history and content', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a2');
  const row = src.inventory.rows[1];
  const oldFile = contentUrl(src.root, row.nodeId, row.revHash);
  const oldBytes = fs.readFileSync(oldFile);
  const sourceBefore = statSignature(src.sourceDb);
  const result = await applyStockDecisions({ sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory, decisions: ledgerFor(src.inventory, [{ n: 2, action: 'retire' }]), apply: true, workDir: work });
  assert.equal(result.applied, true);
  assert.equal(result.dryRun, false);
  assert.equal(result.sourceUnchanged, true);
  assert.deepEqual(statSignature(src.sourceDb), sourceBefore);
  assert.equal(result.autoActivated, 0);
  assert.equal(result.receipts.length, 1);
  const receipt = result.receipts[0];
  assert.equal(receipt.status, 'retired');
  assert.equal(receipt.action, 'retire');
  assert.equal(receipt.oldState, 'draft');
  assert.equal(receipt.newState, 'retired');
  assert.equal(receipt.oldRevision, row.revision);
  assert.equal(receipt.newRevision, row.revision + 1);
  assert.equal(receipt.oldRevHash, row.revHash);
  assert.equal(receipt.newRevHash, row.revHash);
  assert.equal(receipt.written, true);
  const cloneAfter = readSkill(clone, row.nodeId);
  assert.equal(cloneAfter.state, 'retired');
  assert.equal(cloneAfter.revision, row.revision + 1);
  assert.equal(cloneAfter.data.revHash, row.revHash);
  assert.deepEqual(cloneAfter.data.tags, ['seed']);
  assert.equal(cloneAfter.reason, 'm72-b3:retire:2');
  assert.equal(cloneAfter.actor, 'm72-b3-stock');
  const history = revisionRows(clone, row.nodeId);
  assert.equal(history.length, 2);
  assert.equal(history[0].data.revHash, row.revHash);
  assert.equal(history[1].data.revHash, row.revHash);
  assert.equal(history[1].reason, 'm72-b3:retire:2');
  const cloneOldFile = contentUrl(path.dirname(clone), row.nodeId, row.revHash);
  assert.equal(fs.existsSync(cloneOldFile), true);
  assert.deepEqual(fs.readFileSync(cloneOldFile), oldBytes);
  assert.equal(readSkill(src.sourceDb, row.nodeId).state, 'draft');
});

test('b3-app-3 needs-rewrite only appends the tag: draft stays, revision/revHash advance, body and scripts unchanged', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a3');
  const row = src.inventory.rows[2];
  const oldMd = fs.readFileSync(contentUrl(src.root, row.nodeId, row.revHash), 'utf8');
  const oldParsed = parseSkillMarkdown(oldMd);
  const oldScript = fs.readFileSync(contentUrl(src.root, row.nodeId, row.revHash, 'scripts/check.mjs'));
  const oldScriptManifest = row.files.filter((file) => file.path !== 'SKILL.md');
  assert.equal(oldScriptManifest.length, 1);
  const result = await applyStockDecisions({ sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory, decisions: ledgerFor(src.inventory, [{ n: 3, action: 'needs-rewrite' }]), apply: true, workDir: work });
  assert.equal(result.receipts.length, 1);
  const receipt = result.receipts[0];
  assert.equal(receipt.status, 'needs-rewrite-tagged');
  assert.equal(receipt.action, 'needs-rewrite');
  assert.equal(receipt.newState, 'draft');
  assert.equal(receipt.newRevision, row.revision + 1);
  assert.notEqual(receipt.newRevHash, row.revHash);
  assert.deepEqual(receipt.newTags, ['seed', 'needs-rewrite']);
  assert.equal(receipt.written, true);
  const after = readSkill(clone, row.nodeId);
  assert.equal(after.state, 'draft');
  assert.equal(after.revision, row.revision + 1);
  assert.equal(after.data.revHash, receipt.newRevHash);
  assert.deepEqual(after.data.tags, ['seed', 'needs-rewrite']);
  assert.equal(after.reason, 'm72-b3:needs-rewrite:3');
  assert.equal(after.actor, 'm72-b3-stock');
  assert.deepEqual(after.data.files.filter((file) => file.path !== 'SKILL.md'), oldScriptManifest);
  const newMd = fs.readFileSync(contentUrl(path.dirname(clone), row.nodeId, after.data.revHash), 'utf8');
  const newParsed = parseSkillMarkdown(newMd);
  assert.equal(newParsed.ok, true);
  assert.equal(newParsed.body, oldParsed.body, 'body text is unchanged');
  assert.notEqual(newMd, oldMd);
  assert.match(newMd, /tags: \["seed","needs-rewrite"\]/);
  assert.deepEqual(fs.readFileSync(contentUrl(path.dirname(clone), row.nodeId, after.data.revHash, 'scripts/check.mjs')), oldScript);
  assert.equal(fs.existsSync(contentUrl(path.dirname(clone), row.nodeId, row.revHash)), true, 'old revision content dir preserved');
  assert.deepEqual(fs.readFileSync(contentUrl(path.dirname(clone), row.nodeId, row.revHash), 'utf8'), oldMd);
});

test('b3-app-4 apply never activates and writes no approval reviews; active stays zero', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a4');
  const result = await applyStockDecisions({
    sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory,
    decisions: ledgerFor(src.inventory, [{ n: 1, action: 'retire' }, { n: 3, action: 'needs-rewrite' }]), apply: true, workDir: work,
  });
  assert.equal(result.autoActivated, 0);
  assert.deepEqual(result.activeBeforeAfter, { before: 0, after: 0 });
  assert.equal(result.receipts.length, 2);
  assert.ok(result.receipts.every((receipt) => !('activated' in receipt) || receipt.activated === false));
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' AND state = 'active'"), 0);
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM governance_reviews r JOIN gam_nodes n ON n.id = r.node_id WHERE n.type_id = 'skill.entry'"), 0);
  const report = JSON.parse(fs.readFileSync(path.join(work, 'skill-stock-apply-report.json'), 'utf8'));
  assert.equal(report.autoActivated, 0);
  assert.equal(report.summary.autoActivated, 0);
  assert.equal(report.summary.retired, 1);
  assert.equal(report.summary.needsRewrite, 1);
});

test('b3-app-5 defer is zero-write: clone database and content stay byte-identical', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a5');
  const entries = Array.from({ length: 20 }, (_, index) => ({ n: index + 1, action: 'defer' }));
  const result = await applyStockDecisions({ sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory, decisions: ledgerFor(src.inventory, entries), apply: true, workDir: work });
  assert.equal(result.plan.deferred, 20);
  assert.equal(result.plan.planned, 0);
  assert.equal(result.receipts.length, 20);
  assert.ok(result.receipts.every((receipt) => receipt.status === 'deferred' && receipt.written === false));
  assert.equal(result.cloneHashBefore, result.cloneHashAfter);
  assert.equal(sha256File(clone), result.cloneHashBefore);
  assert.equal(result.activeBeforeAfter.after, 0);
  const content = listContentFiles(path.dirname(clone));
  assert.equal(content.length, listContentFiles(src.root).length);
  for (const row of src.inventory.rows) {
    const node = readSkill(clone, row.nodeId);
    assert.equal(node.state, 'draft');
    assert.equal(node.revision, row.revision);
    assert.equal(node.data.revHash, row.revHash);
  }
  assert.equal(fs.existsSync(path.join(work, 'backups')), false, 'no runtime/backup is created for ledger-only defer');
});

test('b3-app-6 per-item failure stops and restores the failed item without half changes', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a6');
  const failing = src.inventory.rows[4];
  const succeeded = src.inventory.rows[3];
  fs.rmSync(contentUrl(src.root, failing.nodeId, failing.revHash), { force: true });
  const dirsBefore = fs.readdirSync(path.join(src.root, 'content', 'skills', failing.nodeId)).sort();
  const sourceBefore = statSignature(src.sourceDb);
  await assert.rejects(
    () => applyStockDecisions({
      sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory,
      decisions: ledgerFor(src.inventory, [{ n: 4, action: 'retire' }, { n: 5, action: 'needs-rewrite' }]),
      apply: true, workDir: work,
    }),
    (error) => error?.exitCode === 5 && error?.code === 'SKILL_STOCK_APPLY_FAILED' && /apply failed at n=5/.test(error.message),
  );
  assert.deepEqual(statSignature(src.sourceDb), sourceBefore);
  const restored = readSkill(clone, failing.nodeId);
  assert.equal(restored.state, 'draft');
  assert.equal(restored.revision, failing.revision);
  assert.equal(restored.data.revHash, failing.revHash);
  assert.deepEqual(restored.data.tags, ['seed']);
  assert.deepEqual(fs.readdirSync(path.join(path.dirname(clone), 'content', 'skills', failing.nodeId)).sort(), dirsBefore);
  const prior = readSkill(clone, succeeded.nodeId);
  assert.equal(prior.state, 'retired');
  assert.equal(prior.revision, succeeded.revision + 1);
  assert.equal(prior.reason, 'm72-b3:retire:4');
  const chain = readReceiptChain(work);
  assert.equal(chain.length, 2);
  assert.equal(chain[0].status, 'retired');
  assert.equal(chain[1].status, 'failed');
  assert.equal(chain[1].n, 5);
  assert.match(chain[1].error, /SKILL_CONTENT_CORRUPT|skill file not found|missing/i);
  assert.equal(chain[1].written, false);
  assert.equal(verifyReceiptChain(chain).valid, true);
  const report = JSON.parse(fs.readFileSync(path.join(work, 'skill-stock-apply-report.json'), 'utf8'));
  assert.equal(report.failedAt.n, 5);
  assert.equal(report.summary.failedReceipts, 1);
  assert.equal(report.summary.retired, 1);
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' AND state = 'active'"), 0);
});

test('b3-app-7 rerun with the same receipts is idempotent and does not duplicate revisions', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a7');
  const decisions = ledgerFor(src.inventory, [{ n: 1, action: 'retire' }, { n: 3, action: 'needs-rewrite' }]);
  const first = await applyStockDecisions({ sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory, decisions, apply: true, workDir: work });
  const revisionsAfterFirst = countQuery(clone, 'SELECT COUNT(*) AS n FROM gam_node_revisions');
  const cloneHash = sha256File(clone);
  const receiptsText = fs.readFileSync(path.join(work, 'receipts.jsonl'), 'utf8');
  const second = await applyStockDecisions({ sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory, decisions, apply: true, workDir: work });
  assert.equal(second.applied, true);
  assert.equal(second.replayedKeys.length, 2);
  assert.deepEqual(second.receipts, first.receipts);
  assert.equal(second.cloneHashBefore, cloneHash);
  assert.equal(second.cloneHashAfter, cloneHash);
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM gam_node_revisions'), revisionsAfterFirst);
  assert.equal(readSkill(clone, src.inventory.rows[0].nodeId).revision, 2);
  assert.equal(readSkill(clone, src.inventory.rows[2].nodeId).revision, 2);
  assert.equal(fs.readFileSync(path.join(work, 'receipts.jsonl'), 'utf8'), receiptsText);
  assert.equal(readReceiptChain(work).length, 2);
  assert.equal(verifyReceiptChain(readReceiptChain(work)).valid, true);
});

test('b3-app-8 disabled feature switches safely reject and restore the clone item', async (t) => {
  const src = await makeSource(t);
  const first = makeWork(t, 'a8a');
  await assert.rejects(
    () => applyStockDecisions({
      sourceDb: src.sourceDb, cloneDb: first.clone, inventory: src.inventory,
      decisions: ledgerFor(src.inventory, [{ n: 2, action: 'retire' }]), apply: true, workDir: first.work,
      disableSwitches: ['skill.lifecycle'],
    }),
    (error) => error?.exitCode === 5 && /apply failed at n=2/.test(error.message) && /feature switch is off|SKILL_FEATURE_DISABLED/.test(error.message),
  );
  const row2 = src.inventory.rows[1];
  const restored2 = readSkill(first.clone, row2.nodeId);
  assert.equal(restored2.state, 'draft');
  assert.equal(restored2.revision, row2.revision);
  assert.equal(restored2.data.revHash, row2.revHash);
  assert.deepEqual(restored2.data.tags, ['seed']);
  const chainA = readReceiptChain(first.work);
  assert.equal(chainA.length, 1);
  assert.equal(chainA[0].status, 'failed');
  assert.equal(chainA[0].errorCode, 'SKILL_FEATURE_DISABLED');
  assert.equal(verifyReceiptChain(chainA).valid, true);
  const second = makeWork(t, 'a8b');
  await assert.rejects(
    () => applyStockDecisions({
      sourceDb: src.sourceDb, cloneDb: second.clone, inventory: src.inventory,
      decisions: ledgerFor(src.inventory, [{ n: 3, action: 'needs-rewrite' }]), apply: true, workDir: second.work,
      disableSwitches: ['skill.draft'],
    }),
    (error) => error?.exitCode === 5 && /apply failed at n=3/.test(error.message) && /feature switch is off|SKILL_FEATURE_DISABLED/.test(error.message),
  );
  const row3 = src.inventory.rows[2];
  const restored3 = readSkill(second.clone, row3.nodeId);
  assert.equal(restored3.state, 'draft');
  assert.equal(restored3.revision, row3.revision);
  assert.equal(restored3.data.revHash, row3.revHash);
  assert.deepEqual(restored3.data.tags, ['seed']);
  assert.deepEqual(fs.readdirSync(path.join(path.dirname(second.clone), 'content', 'skills', row3.nodeId)).sort(), [row3.revHash]);
  assert.equal(countQuery(second.clone, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' AND state = 'active'"), 0);
});

test('b3-app-9 an existing active skill is never modified or re-reviewed', async (t) => {
  const src = await makeSource(t, { activeExtra: true });
  const { work, clone } = makeWork(t, 'a9');
  assert.equal(src.inventory.counts.active, 1);
  const activeBefore = readSkill(src.sourceDb, src.activeId);
  const reviewsBefore = countQuery(src.sourceDb, "SELECT COUNT(*) AS n FROM governance_reviews r JOIN gam_nodes n ON n.id = r.node_id WHERE n.type_id = 'skill.entry'");
  assert.equal(activeBefore.state, 'active');
  assert.equal(reviewsBefore, 1);
  const result = await applyStockDecisions({
    sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory,
    decisions: ledgerFor(src.inventory, [{ n: 2, action: 'retire' }, { n: 3, action: 'needs-rewrite' }]), apply: true, workDir: work,
  });
  assert.deepEqual(result.activeBeforeAfter, { before: 1, after: 1 });
  const activeAfter = readSkill(clone, src.activeId);
  assert.deepEqual(activeAfter, activeBefore);
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM governance_reviews r JOIN gam_nodes n ON n.id = r.node_id WHERE n.type_id = 'skill.entry'"), reviewsBefore);
  assert.equal(readSkill(clone, src.inventory.rows[1].nodeId).state, 'retired');
  assert.equal(readSkill(clone, src.inventory.rows[2].nodeId).state, 'draft');
});

test('b3-app-10 receipts read back exactly and the report hash chain is sealed', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a10');
  const decisions = ledgerFor(src.inventory, [{ n: 2, action: 'retire' }, { n: 3, action: 'needs-rewrite' }, { n: 1, action: 'defer' }]);
  const customReport = path.join(work, 'custom', 'stock-report.json');
  const result = await applyStockDecisions({ sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory, decisions, apply: true, workDir: work, reportOut: customReport });
  assert.equal(fs.existsSync(customReport), true);
  assert.equal(fs.existsSync(path.join(work, 'skill-stock-apply-report.json')), false);
  const report = JSON.parse(fs.readFileSync(customReport, 'utf8'));
  assert.equal(report.schema, STOCK_APPLY_SCHEMA);
  assert.equal(report.autoActivated, 0);
  assert.equal(report.sourceUnchanged, true);
  assert.deepEqual(report.activeBeforeAfter, { before: 0, after: 0 });
  assert.equal(report.planDigest, result.plan.digest);
  assert.equal(report.summary.retired, 1);
  assert.equal(report.summary.needsRewrite, 1);
  assert.equal(report.summary.deferredReceipts, 1);
  assert.equal(report.summary.undecided, 17);
  assert.equal(report.receipts.length, 3);
  assert.equal(verifyReceiptChain(report.receipts).valid, true);
  assert.equal(report.audit.finalReceiptHash, report.receipts[2].receiptHash);
  const auditChain = JSON.parse(fs.readFileSync(path.join(work, 'audit-chain.json'), 'utf8'));
  assert.equal(auditChain.count, 3);
  assert.equal(auditChain.finalReceiptHash, report.audit.finalReceiptHash);
  const byN = new Map(report.receipts.map((receipt) => [receipt.n, receipt]));
  for (const [n, action] of [[2, 'retire'], [3, 'needs-rewrite'], [1, 'defer']]) {
    const receipt = byN.get(n);
    const row = src.inventory.rows[n - 1];
    const input = decisions.find((line) => line.n === n);
    assert.equal(receipt.itemKey, 'skill-stock:' + n + ':' + row.revHash + ':' + input.seq);
    assert.equal(receipt.action, action);
    assert.equal(receipt.reason, input.reason);
    assert.equal(receipt.decidedBy, input.decidedBy);
    assert.equal(receipt.decidedAt, input.decidedAt);
    assert.equal(receipt.oldRevHash, row.revHash);
    const after = readSkill(clone, row.nodeId);
    if (action === 'defer') {
      assert.equal(receipt.status, 'deferred');
      assert.equal(receipt.written, false);
      assert.equal(after.state, 'draft');
      assert.equal(after.revision, row.revision);
      assert.equal(after.data.revHash, row.revHash);
    } else if (action === 'retire') {
      assert.equal(receipt.status, 'retired');
      assert.equal(after.state, receipt.newState);
      assert.equal(after.revision, receipt.newRevision);
      assert.equal(after.data.revHash, receipt.newRevHash);
    } else {
      assert.equal(receipt.status, 'needs-rewrite-tagged');
      assert.equal(after.state, 'draft');
      assert.equal(after.revision, receipt.newRevision);
      assert.equal(after.data.revHash, receipt.newRevHash);
      assert.deepEqual(after.data.tags, receipt.newTags);
    }
  }
  assert.equal(verifyReceiptChain(result.receipts).valid, true);
});

test('b3-app-11 evidence and near-duplicate audits only report and never merge or change unrelated rows', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a11');
  const before = {
    evidence: countQuery(src.sourceDb, 'SELECT COUNT(*) AS n FROM governance_evidence'),
    reviews: countQuery(src.sourceDb, 'SELECT COUNT(*) AS n FROM governance_reviews'),
    feedback: countQuery(src.sourceDb, 'SELECT COUNT(*) AS n FROM governance_feedback'),
    totalSkills: countQuery(src.sourceDb, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry'"),
  };
  assert.deepEqual(src.inventory.possibleFamilies.map((family) => family.n), [[11, 12], [16, 17], [18, 19]]);
  assert.ok(src.inventory.rows.every((row) => row.evidence.status === 'needs-evidence'));
  const result = await applyStockDecisions({
    sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory,
    decisions: ledgerFor(src.inventory, [{ n: 12, action: 'retire' }, { n: 17, action: 'needs-rewrite' }, { n: 19, action: 'defer' }]),
    apply: true, workDir: work,
  });
  assert.equal(result.receipts.length, 3);
  assert.equal(readSkill(clone, src.inventory.rows[10].nodeId).state, 'draft', '#11 is not auto-merged');
  assert.equal(readSkill(clone, src.inventory.rows[11].nodeId).state, 'retired');
  assert.equal(readSkill(clone, src.inventory.rows[15].nodeId).state, 'draft', '#16 is not touched');
  assert.equal(readSkill(clone, src.inventory.rows[16].nodeId).state, 'draft', '#17 stays draft with tag');
  assert.deepEqual(readSkill(clone, src.inventory.rows[16].nodeId).data.tags, ['seed', 'needs-rewrite']);
  assert.equal(readSkill(clone, src.inventory.rows[17].nodeId).state, 'draft', '#18 is not touched');
  assert.equal(readSkill(clone, src.inventory.rows[18].nodeId).state, 'draft', '#19 defer is zero-write');
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM governance_evidence'), before.evidence);
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM governance_reviews'), before.reviews);
  assert.equal(countQuery(clone, 'SELECT COUNT(*) AS n FROM governance_feedback'), before.feedback);
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry'"), before.totalSkills);
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' AND state = 'retired'"), 1);
  assert.equal(countQuery(clone, "SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' AND state = 'draft'"), 19);
});

test('b3-app-12 retire and needs-rewrite never delete old content or files', async (t) => {
  const src = await makeSource(t);
  const { work, clone } = makeWork(t, 'a12');
  const retireRow = src.inventory.rows[1];
  const rewriteRow = src.inventory.rows[2];
  const retireDir = path.join(src.root, 'content', 'skills', retireRow.nodeId, retireRow.revHash);
  const rewriteDir = path.join(src.root, 'content', 'skills', rewriteRow.nodeId, rewriteRow.revHash);
  const retireBytes = fs.readFileSync(path.join(retireDir, 'SKILL.md'));
  const rewriteBytes = fs.readFileSync(path.join(rewriteDir, 'SKILL.md'));
  const scriptBytes = fs.readFileSync(path.join(rewriteDir, 'scripts', 'check.mjs'));
  const sourceFiles = listContentFiles(src.root);
  const result = await applyStockDecisions({
    sourceDb: src.sourceDb, cloneDb: clone, inventory: src.inventory,
    decisions: ledgerFor(src.inventory, [{ n: 2, action: 'retire' }, { n: 3, action: 'needs-rewrite' }]), apply: true, workDir: work,
  });
  assert.equal(result.receipts.length, 2);
  const cloneRoot = path.dirname(clone);
  const cloneRetireDir = path.join(cloneRoot, 'content', 'skills', retireRow.nodeId, retireRow.revHash);
  const cloneRewriteOldDir = path.join(cloneRoot, 'content', 'skills', rewriteRow.nodeId, rewriteRow.revHash);
  const newRevHash = result.receipts.find((receipt) => receipt.n === 3).newRevHash;
  const cloneRewriteNewDir = path.join(cloneRoot, 'content', 'skills', rewriteRow.nodeId, newRevHash);
  assert.deepEqual(fs.readFileSync(path.join(cloneRetireDir, 'SKILL.md')), retireBytes);
  assert.deepEqual(fs.readFileSync(path.join(cloneRewriteOldDir, 'SKILL.md')), rewriteBytes);
  assert.deepEqual(fs.readFileSync(path.join(cloneRewriteOldDir, 'scripts', 'check.mjs')), scriptBytes);
  assert.equal(fs.existsSync(path.join(cloneRewriteNewDir, 'SKILL.md')), true);
  assert.deepEqual(fs.readFileSync(path.join(cloneRewriteNewDir, 'scripts', 'check.mjs')), scriptBytes);
  const cloneFiles = listContentFiles(cloneRoot);
  assert.ok(sourceFiles.every((file) => cloneFiles.includes(file)), 'every source content file is still present in the clone');
  assert.equal(cloneFiles.length, sourceFiles.length + 2, 'needs-rewrite adds exactly one new version directory (SKILL.md + preserved script)');
  assert.equal(sourceFiles.filter((file) => file.startsWith(path.join('content', 'skills', retireRow.nodeId))).length,
    cloneFiles.filter((file) => file.startsWith(path.join('content', 'skills', retireRow.nodeId))).length);
});
