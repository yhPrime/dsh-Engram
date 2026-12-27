import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { inventoryFromDatabase, sha256File } from '../../../../scripts/m72/skill-stock-inventory.mjs';
import { STOCK_SKILL_SCHEMA, canonicalTitle, skillStockContentHash } from '../../../../scripts/m72/skill-stock-core.mjs';

const TITLES = [
  'native-module-adoption-evaluation',
  '技能审阅页独立复核清单',
  'dsh-engram kernel regression gate',
  'engram-kernel fix re-verification',
  'Handoff segment overflow archiving',
  'm4-replay-isolated-run',
  'engram-m4-s2-recall-filters',
  'isolated-mutation-negative-verification',
  '插件 detach/remount 生命周期回归',
  '多包工作区发布打包与隔离审计',
  '真实Provider端到端验收门禁',
  'real-provider-e2e-预算门禁与隔离验证',
  'EigenFlux 角色卡安全改写',
  'EigenFlux 项目信息文件维护',
  '跨工作区周工作回顾',
  'DSH插件自包含离线Bundle构建',
  'dsh-engram 离线 bundle 发布与官方安装验收',
  'S4t 真实库降级执行 SOP',
  'S4t rule demotion real execution SOP',
  'Engram data wiring SOP',
];
const sha = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

function fixture(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3inv-'));
  const db = path.join(dir, 'engram.db');
  const d = new DatabaseSync(db);
  d.exec([
    'CREATE TABLE gam_nodes(id TEXT PRIMARY KEY, type_id TEXT, schema_version INTEGER, revision INTEGER, state TEXT, created_at TEXT, updated_at TEXT);',
    'CREATE TABLE gam_node_revisions(node_id TEXT, revision INTEGER, data_json TEXT, actor TEXT, reason TEXT, created_at TEXT);',
    'CREATE TABLE governance_evidence(id TEXT PRIMARY KEY, node_id TEXT, stance TEXT);',
    'CREATE TABLE governance_reviews(id TEXT PRIMARY KEY, node_id TEXT, decision TEXT);',
    'CREATE TABLE governance_feedback(id TEXT PRIMARY KEY, node_id TEXT, outcome TEXT);',
    'CREATE TABLE engram_sleep_items(source_id TEXT, batch_id TEXT, item_index INTEGER, kind TEXT, status TEXT, node_id TEXT, created_at TEXT);',
  ].join('\n'));
  const count = over.count ?? 20;
  const titles = over.titles ?? TITLES;
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const n = i + 1;
    const id = 'id-' + String(n).padStart(2, '0');
    const title = titles[i] ?? ('title-' + n);
    const description = 'description ' + n;
    const whenToUse = 'when ' + n;
    const files = [{ path: 'SKILL.md', sha256: sha('body ' + n), size: 10 }];
    const revHash = sha('revision ' + n);
    const data = { name: title, description, whenToUse, tags: ['seed'], revHash, files };
    const createdAt = '2026-12-23T16:' + String(10 + i).padStart(2, '0') + ':00.000Z';
    d.prepare('INSERT INTO gam_nodes VALUES (?,?,?,?,?,?,?)').run(id, 'skill.entry', 1, 1, 'draft', createdAt, createdAt);
    d.prepare('INSERT INTO gam_node_revisions VALUES (?,?,?,?,?,?)').run(id, 1, JSON.stringify(data), 'skill-pack', null, createdAt);
    d.prepare('INSERT INTO engram_sleep_items VALUES (?,?,?,?,?,?,?)').run('src', 'sleep-run-' + n, n, 'skill', 'created', id, createdAt);
    rows.push({ n, id, title, createdAt, run: 'sleep-run-' + n, contentHash: skillStockContentHash({ title, description, whenToUse, files, revHash }) });
  }
  for (const extra of over.extras ?? []) {
    const { id, type, state, title, schema = 1 } = extra;
    const createdAt = '2026-12-20T00:00:00.000Z';
    d.prepare('INSERT INTO gam_nodes VALUES (?,?,?,?,?,?,?)').run(id, type, schema, 1, state, createdAt, createdAt);
    d.prepare('INSERT INTO gam_node_revisions VALUES (?,?,?,?,?,?)').run(id, 1, JSON.stringify({ name: title ?? id, description: 'x', revHash: sha(id), files: [] }), 'fixture', null, createdAt);
  }
  d.close();
  return { dir, db, rows, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('b3-inv-1 fixture reports 20 draft / 0 active / 0 reviews / 0 feedback and matched sleep items', () => {
  const f = fixture({ extras: [{ id: 'mem-1', type: 'memory.fact', state: 'active' }, { id: 'exp-1', type: 'experience.lesson', state: 'candidate' }] });
  try {
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.equal(inv.schema, STOCK_SKILL_SCHEMA);
    assert.equal(inv.mode, 'read-only');
    assert.equal(inv.counts.listed, 20);
    assert.equal(inv.counts.draft, 20);
    assert.equal(inv.counts.active, 0);
    assert.equal(inv.counts.deprecated, 0);
    assert.equal(inv.counts.retired, 0);
    assert.equal(inv.counts.reviews, 0);
    assert.equal(inv.counts.feedback, 0);
    assert.equal(inv.counts.executions, 0);
    assert.equal(inv.counts.sleepItemsSkillCreated, 20);
    assert.equal(inv.counts.sleepItemsMatched, 20);
    assert.equal(inv.rows.length, 20);
    assert.equal(inv.diagnosticAligned, true);
  } finally { f.cleanup(); }
});

test('b3-inv-2 diagnostics align all 20 rows by n / id / contentHash / createdAt / run', () => {
  const f = fixture();
  try {
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.equal(inv.rows.length, 20);
    for (const expected of f.rows) {
      const row = inv.rows.find((entry) => entry.n === expected.n);
      assert.ok(row, 'row n=' + expected.n);
      assert.equal(row.nodeId, expected.id);
      assert.equal(row.title, expected.title);
      assert.equal(row.createdAt, expected.createdAt);
      assert.equal(row.contentHash, expected.contentHash);
      assert.equal(row.runId, expected.run);
      assert.equal(row.sourceSuggestion, expected.n === 12 || expected.n === 17 || expected.n === 19 || [2, 3, 4, 6, 7, 10, 13, 14, 18, 20].includes(expected.n) ? 'retire' : 'needs-rewrite');
    }
    assert.equal(inv.rows.filter((row) => row.sourceSuggestion === 'retire').length, 13);
    assert.equal(inv.rows.filter((row) => row.sourceSuggestion === 'needs-rewrite').length, 7);
  } finally { f.cleanup(); }
});

test('b3-inv-3 normalization leaves 20 unique titles and proves zero hard duplicates', () => {
  const f = fixture();
  try {
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.equal(inv.normalized.uniqueTitles, 20);
    assert.equal(inv.normalized.uniqueNormalizedTitles, 20);
    assert.equal(inv.normalized.exactDuplicateCount, 0);
    assert.deepEqual(inv.normalized.exactDuplicateGroups, []);
    assert.equal(new Set(inv.rows.map((row) => canonicalTitle(row.title))).size, 20);
    assert.equal(canonicalTitle('S4t 真实库降级执行 SOP'), canonicalTitle('s4t真实库降级执行sop'));
    assert.notEqual(canonicalTitle('S4t 真实库降级执行 SOP'), canonicalTitle('S4t rule demotion real execution SOP'));
  } finally { f.cleanup(); }
});

test('b3-inv-4 three near-duplicate families are labeled accurately without changing state', () => {
  const f = fixture();
  try {
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.deepEqual(inv.possibleFamilies.map((family) => family.n), [[11, 12], [16, 17], [18, 19]]);
    assert.deepEqual(inv.possibleFamilies.map((family) => family.familyId), ['P1', 'P2', 'P3']);
    assert.ok(inv.possibleFamilies.every((family) => family.autoMerged === false && family.basis === 'diagnostic-manual-review'));
    for (const row of inv.rows) {
      assert.equal(row.state, 'draft');
      const family = inv.possibleFamilies.find((entry) => entry.n.includes(row.n));
      assert.equal(row.clusterId, family ? family.familyId : null);
    }
    assert.equal(inv.rows.find((row) => row.n === 11).clusterId, 'P1');
    assert.equal(inv.rows.find((row) => row.n === 12).clusterId, 'P1');
    assert.equal(inv.rows.find((row) => row.n === 16).clusterId, 'P2');
    assert.equal(inv.rows.find((row) => row.n === 17).clusterId, 'P2');
    assert.equal(inv.rows.find((row) => row.n === 18).clusterId, 'P3');
    assert.equal(inv.rows.find((row) => row.n === 19).clusterId, 'P3');
    assert.equal(inv.rows.find((row) => row.n === 1).clusterId, null);
  } finally { f.cleanup(); }
});

test('b3-inv-5 evidence audit shows zero real executions and needs-evidence for every row', () => {
  const f = fixture();
  try {
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.ok(inv.rows.every((row) => row.evidence.status === 'needs-evidence'));
    assert.ok(inv.rows.every((row) => row.evidence.executions === 0 && row.evidence.executionEvidence === 'none'));
    assert.ok(inv.rows.every((row) => row.evidence.qualifiesForActive === false && row.evidence.canAutoActivate === false));
    assert.equal(inv.evidenceAudit.status, 'needs-evidence');
    assert.equal(inv.evidenceAudit.executions, 0);
    assert.equal(inv.evidenceAudit.qualifiesForActive, false);
    assert.equal(inv.evidenceAudit.canAutoActivate, false);
    assert.equal(inv.evidenceAudit.reviews, 0);
    assert.equal(inv.evidenceAudit.feedback, 0);
  } finally { f.cleanup(); }
});

test('b3-inv-6 read-only inventory keeps source sha256 / size / mtime identical', () => {
  const f = fixture();
  try {
    const beforeStat = fs.statSync(f.db);
    const before = { sha256: sha256File(f.db), size: beforeStat.size, mtimeMs: beforeStat.mtimeMs };
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    const afterStat = fs.statSync(f.db);
    const after = { sha256: sha256File(f.db), size: afterStat.size, mtimeMs: afterStat.mtimeMs };
    assert.deepEqual(after, before);
    assert.equal(inv.source.readOnly, true);
    assert.equal(inv.source.unchanged, true);
    assert.equal(inv.source.hashUnchanged, true);
    assert.equal(inv.source.sizeUnchanged, true);
    assert.equal(inv.source.mtimeUnchanged, true);
    assert.deepEqual(inv.source.before, before);
    assert.deepEqual(inv.source.after, before);
  } finally { f.cleanup(); }
});

test('b3-inv-7 missing or extra draft rows hard fail instead of guessing', () => {
  const missing = fixture({ count: 19 });
  try {
    assert.throws(() => inventoryFromDatabase(missing.db), /draft count 19 != 20/);
  } finally { missing.cleanup(); }
  const extra = fixture({ count: 21 });
  try {
    assert.throws(() => inventoryFromDatabase(extra.db), /draft count 21 != 20/);
  } finally { extra.cleanup(); }
});

test('b3-inv-8 diagnostic id / title / contentHash mismatch, missing or extra entries hard fail', () => {
  const f = fixture();
  try {
    const badId = f.rows.map((row) => ({ ...row }));
    badId[3].id = 'wrong-id';
    assert.throws(() => inventoryFromDatabase(f.db, { diagnostic: badId }), /did not align with diagnostic: id mismatch at n=4/);
    const badTitle = f.rows.map((row) => ({ ...row }));
    badTitle[5].title = 'wrong title';
    assert.throws(() => inventoryFromDatabase(f.db, { diagnostic: badTitle }), /did not align with diagnostic: title mismatch at n=6/);
    const badHash = f.rows.map((row) => ({ ...row }));
    badHash[8].contentHash = '0'.repeat(64);
    assert.throws(() => inventoryFromDatabase(f.db, { diagnostic: badHash }), /did not align with diagnostic: contentHash mismatch at n=9/);
    const missing = f.rows.slice(0, 19);
    assert.throws(() => inventoryFromDatabase(f.db, { diagnostic: missing }), /did not align with diagnostic/);
    const extra = [...f.rows, { ...f.rows[0], n: 21, id: 'extra' }];
    assert.throws(() => inventoryFromDatabase(f.db, { diagnostic: extra }), /did not align with diagnostic/);
  } finally { f.cleanup(); }
});

test('b3-inv-9 normalized titles are ledger analysis only and never mutate titles or the database', () => {
  const f = fixture();
  try {
    const before = sha256File(f.db);
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.deepEqual(inv.rows.map((row) => row.title), TITLES);
    assert.equal(inv.rows[0].title, 'native-module-adoption-evaluation');
    assert.equal(inv.rows[10].title, '真实Provider端到端验收门禁');
    assert.equal(sha256File(f.db), before);
    const holder = { title: '  S4T  Real  SOP! ' };
    assert.equal(canonicalTitle(holder.title), 's4trealsop');
    assert.equal(holder.title, '  S4T  Real  SOP! ');
  } finally { f.cleanup(); }
});

test('b3-inv-10 draft scope excludes memory / experience and active skills', () => {
  const f = fixture({
    extras: [
      { id: 'mem-draft', type: 'memory.fact', state: 'draft' },
      { id: 'exp-candidate', type: 'experience.lesson', state: 'candidate' },
      { id: 'skill-active', type: 'skill.entry', state: 'active', title: 'active skill must not be listed' },
      { id: 'skill-retired', type: 'skill.entry', state: 'retired', title: 'retired skill must not be listed' },
    ],
  });
  try {
    const inv = inventoryFromDatabase(f.db, { diagnostic: f.rows });
    assert.equal(inv.rows.length, 20);
    assert.ok(inv.rows.every((row) => row.state === 'draft'));
    assert.ok(inv.rows.every((row) => row.nodeId.startsWith('id-')));
    const ids = new Set(inv.rows.map((row) => row.nodeId));
    for (const excluded of ['mem-draft', 'exp-candidate', 'skill-active', 'skill-retired']) assert.equal(ids.has(excluded), false);
    assert.equal(inv.counts.active, 1);
    assert.equal(inv.counts.retired, 1);
    assert.equal(inv.counts.draft, 20);
  } finally { f.cleanup(); }
});
