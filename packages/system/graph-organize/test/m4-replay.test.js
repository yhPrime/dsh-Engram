// M4 S3 replay runner tests: synthetic fixtures only; no real 151 snapshot is read here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { runReplay, classifyMemoryData, replayExtractor } from '../../../../scripts/m4-replay.mjs';

const TYPE_ID = { memory: 'memory.fact', experience: 'experience.lesson', skill: 'skill.entry' };

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function readJsonl(filePath) {
  return fs.readFileSync(filePath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function queryDb(dbPath, sql, ...params) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).all(...params); }
  finally { db.close(); }
}

function tableCounts(dbPath, tables) {
  return Object.fromEntries(tables.map((table) => [table, queryDb(dbPath, `SELECT COUNT(*) AS n FROM ${table}`)[0].n]));
}

function makeFixture(t, records) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4-replay-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ } });
  const srcDir = path.join(root, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  const snapshotPath = path.join(srcDir, 'engram.db');
  const baseMs = Date.parse('2026-12-24T04:00:00.000Z');
  const db = new DatabaseSync(snapshotPath);
  const nodes = [];
  try {
    db.exec(`
      CREATE TABLE gam_nodes (
        id TEXT PRIMARY KEY, type_id TEXT NOT NULL, schema_version INTEGER NOT NULL, revision INTEGER NOT NULL,
        state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE gam_node_revisions (
        node_id TEXT NOT NULL, revision INTEGER NOT NULL, type_id TEXT NOT NULL, schema_version INTEGER NOT NULL,
        state TEXT NOT NULL, data_json TEXT NOT NULL, actor TEXT, reason TEXT, created_at TEXT NOT NULL,
        PRIMARY KEY (node_id, revision)
      );
    `);
    const insertNode = db.prepare('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)');
    const insertRevision = db.prepare('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
    const counts = { memory: 0, experience: 0, skill: 0 };
    records.forEach((record, index) => {
      const typeId = record.typeId ?? TYPE_ID[record.kind];
      const state = record.state ?? (record.kind === 'skill' ? 'draft' : 'candidate');
      const createdAt = record.createdAt ?? new Date(baseMs + index * 1000).toISOString();
      const dataJson = JSON.stringify(record.payload);
      insertNode.run(record.id, typeId, 1, 1, state, createdAt, createdAt);
      insertRevision.run(record.id, 1, typeId, 1, state, dataJson, 'fixture', null, createdAt);
      counts[record.kind] += 1;
      nodes.push({
        rank: index + 1, id: record.id, typeId, kind: record.kind, state, createdAt, revision: 1,
        payloadKeys: Object.keys(record.payload), payloadSha256: sha256(dataJson),
      });
    });
    const countsWithTotal = { ...counts, total: records.length };
    const snapshotSha256 = sha256(fs.readFileSync(snapshotPath));
    const manifestPath = path.join(root, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({
      generatedAt: '2026-12-24T05:00:00.000Z', snapshotSha256, predicate: 'synthetic M4 replay fixture',
      cutoffCreatedAt: nodes[nodes.length - 1]?.createdAt ?? null, counts: countsWithTotal, nodes,
    }, null, 2) + '\n');
    return { root, snapshotPath, manifestPath, snapshotSha256 };
  } finally { db.close(); }
}

function skillPayload(name) {
  return { name, description: 'Synthetic fixture skill without a gate', revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 12 }] };
}

test('M4 replay dry-run copies source, verifies hashes, classifies conservatively and writes no dataRoot', async (t) => {
  const ids = {
    pref: '11111111-1111-4111-8111-111111111111',
    rule: '22222222-2222-4222-8222-222222222222',
    weak: '33333333-3333-4333-8333-333333333333',
    oneOff: '44444444-4444-4444-8444-444444444444',
    experience: '55555555-5555-4555-8555-555555555555',
    skill: '66666666-6666-4666-8666-666666666666',
    terminal: '77777777-7777-4777-8777-777777777777',
  };
  const fixture = makeFixture(t, [
    { id: ids.pref, kind: 'memory', payload: { title: '磁盘排查方式', text: '用户偏好占用排查用 robocopy 一次汇总。' } },
    { id: ids.rule, kind: 'memory', payload: { title: '清理后对账', text: '用户要求清理后必须复扫并对账。' } },
    { id: ids.weak, kind: 'memory', payload: { title: '性能观察', text: '可能以后需要进一步观察性能。' } },
    { id: ids.oneOff, kind: 'memory', payload: { title: 'P7 定位', text: '用户希望 P7 用多种语法写法做对照。' } },
    { id: ids.experience, kind: 'experience', payload: { title: '静态与实测分开', text: '评审中未经复现的缺陷要标注为静态确认。' } },
    { id: ids.skill, kind: 'skill', payload: skillPayload('fixture-dry-run-skill') },
    { id: ids.terminal, kind: 'memory', state: 'superseded', payload: { title: '旧终态', text: '旧版已被替代的经验，不应复活。' } },
  ]);
  const beforeHash = sha256(fs.readFileSync(fixture.snapshotPath));
  const runDir = path.join(fixture.root, 'run-dry');
  const summary = await runReplay({ mode: 'dry-run', runId: 'fixture-dry', runDir, manifestPath: fixture.manifestPath, snapshotPath: fixture.snapshotPath });

  assert.equal(summary.mode, 'dry-run');
  assert.equal(summary.status, 'ok');
  assert.equal(summary.counts.manifestTotal, 7);
  assert.equal(summary.counts.replayableTotal, 6);
  assert.equal(summary.counts.excludedTerminal, 1);
  assert.equal(summary.counts.excludedOther, 0);
  assert.equal(summary.counts.excludedTerminalRecords[0].sourceId, ids.terminal);
  assert.equal(summary.expected.total, 6);
  assert.equal(summary.expected.active, 1);
  assert.equal(summary.expected.dormant, 4);
  assert.equal(summary.expected.skipped, 1);
  assert.equal(summary.expected.failed, 0);
  assert.deepEqual(summary.expected.byKind.memory, { total: 4, active: 1, dormant: 3, skipped: 0, rejected: 0, duplicate: 0, failed: 0 });
  assert.deepEqual(summary.activeMemory.map((item) => item.sourceId), [ids.pref]);
  assert.deepEqual(summary.activeMemory.map((item) => item.inferredKind), ['preference']);
  assert.deepEqual(summary.activeMemory.map((item) => item.evidence), [['explicit-user-preference']]);
  // M7 S5: rule wording is report-only intelligence; it is not stored as rule material/kind
  // and therefore is expected to remain dormant as plain memory material.
  assert.deepEqual(summary.ruleMaterials.map((item) => item.sourceId), [ids.rule]);
  assert.equal(summary.ruleMaterials[0].inferredKind, 'rule');
  assert.deepEqual(summary.ruleMaterials[0].evidence, ['explicit-user-rule']);
  assert.match(summary.ruleMaterials[0].marker, /^用户要求/u);
  assert.equal(summary.ruleMaterials[0].storedDataKind, null);
  assert.equal(summary.source.snapshotUnmodified, true);
  assert.equal(summary.source.copiedSha256, summary.source.snapshotSha256);
  assert.equal(summary.source.manifestSha256, sha256(fs.readFileSync(fixture.manifestPath)));
  assert.equal(sha256(fs.readFileSync(fixture.snapshotPath)), beforeHash);
  assert.equal(sha256(fs.readFileSync(path.join(runDir, 'source', 'engram.db'))), beforeHash);
  assert.equal(fs.existsSync(path.join(runDir, 'dataRoot')), false, 'dry-run must not create an isolated dataRoot');

  const inventory = readJsonl(path.join(runDir, 'inventory.jsonl'));
  const report = readJsonl(path.join(runDir, 'run-report.jsonl'));
  assert.equal(inventory.length, 7);
  assert.equal(report.length, 6);
  assert.equal(inventory.find((row) => row.sourceId === ids.terminal).disposition, 'excluded-terminal');
  assert.equal(report.some((row) => row.sourceId === ids.terminal), false);
  const bySource = new Map(report.map((row) => [row.sourceId, row]));
  assert.equal(bySource.get(ids.pref).expectedOutcome, 'active');
  assert.equal(bySource.get(ids.rule).expectedOutcome, 'dormant');
  assert.equal(bySource.get(ids.rule).classification.kind, 'rule');
  assert.equal(bySource.get(ids.weak).expectedOutcome, 'dormant');
  assert.equal(bySource.get(ids.weak).classification.kind, null);
  assert.equal(bySource.get(ids.oneOff).expectedOutcome, 'dormant');
  assert.equal(bySource.get(ids.oneOff).classification.kind, null);
  assert.equal(bySource.get(ids.experience).expectedOutcome, 'dormant');
  assert.equal(bySource.get(ids.experience).classification.reasonCode, 'insufficient-independent-support-and-real-outcome');
  assert.equal(bySource.get(ids.skill).expectedOutcome, 'skipped');
  assert.equal(bySource.get(ids.skill).expectedReasonCode, 'skill-gate-unavailable');
  assert.equal(bySource.get(ids.pref).planned.candidateKind, 'memory');
  assert.equal(bySource.get(ids.pref).planned.dataKind, 'preference');
  assert.equal(bySource.get(ids.rule).planned.dataKind, null, 'rule classification must not be written into material data.kind');
  const ruleInventory = inventory.find((row) => row.sourceId === ids.rule);
  assert.equal(ruleInventory.disposition, 'replayable');
  assert.equal(ruleInventory.candidate.dataKind, null);
  assert.deepEqual([...ruleInventory.candidate.payloadKeys].sort(), ['text', 'title']);
  assert.equal(bySource.get(ids.experience).planned.observedOutcome, null);
  assert.equal(bySource.get(ids.skill).planned.operation, 'draft');
  assert.deepEqual(classifyMemoryData({ title: 'x', text: '用户偏好 A' }).kind, 'preference');
  assert.equal(classifyMemoryData({ title: 'x', text: '用户希望 P7 做对照' }).kind, null);
  assert.equal(classifyMemoryData({ title: '规则', text: '产物必须由脚本生成' }).kind, null);
  assert.equal(classifyMemoryData({ title: '课件改稿', text: '用户做课件文案去 AI 味改稿时要求先出逐条对照审阅稿。' }).kind, 'rule');
});

test('M4 replay execute is isolated, auditable, deterministic and idempotent; terminal history is not resurrected', async (t) => {
  const ids = {
    pref: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    weak: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    experience: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    skill: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    terminal: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  };
  const fixture = makeFixture(t, [
    { id: ids.pref, kind: 'memory', payload: { title: '明确偏好', text: '用户偏好使用隔离快照。' } },
    { id: ids.weak, kind: 'memory', payload: { title: '弱推测', text: '可能会需要额外观察。' } },
    { id: ids.experience, kind: 'experience', payload: { title: '只有经验正文', text: '评审中要把静态确认与实测分开。' } },
    { id: ids.skill, kind: 'skill', payload: skillPayload('fixture-execute-skill') },
    { id: ids.terminal, kind: 'memory', state: 'rejected', payload: { title: '旧被拒终态', text: '旧终态不应重生。' } },
  ]);
  const beforeHash = sha256(fs.readFileSync(fixture.snapshotPath));
  const runDir = path.join(fixture.root, 'run-exec');
  const summary1 = await runReplay({ mode: 'execute', runId: 'fixture-exec', runDir, manifestPath: fixture.manifestPath, snapshotPath: fixture.snapshotPath });
  assert.equal(summary1.mode, 'execute');
  assert.equal(summary1.status, 'ok');
  assert.equal(summary1.outcomes.total, 4);
  assert.equal(summary1.outcomes.active, 0, 'auto-activation is off by default, so the explicit preference stays dormant');
  assert.equal(summary1.outcomes.dormant, 3);
  assert.equal(summary1.outcomes.skipped, 1);
  assert.equal(summary1.outcomes.failed, 0);
  assert.equal(summary1.outcomes.alreadyOrganized, 0);
  assert.equal(summary1.governanceRun.kind, 'replay');
  assert.equal(summary1.governanceRun.status, 'succeeded');
  assert.equal(summary1.governanceRun.stats.outcomes.active, 0);
  assert.equal(summary1.governanceRun.stats.alreadyOrganized, 0);
  assert.equal(summary1.governanceRun.cursorBefore.targetTotal, 4);
  assert.equal(sha256(fs.readFileSync(fixture.snapshotPath)), beforeHash);
  assert.equal(fs.existsSync(path.join(fixture.root, 'run-exec-dataRoot')), false);

  const reportPath = path.join(runDir, 'run-report.jsonl');
  const rows1 = readJsonl(reportPath);
  assert.equal(rows1.length, 4);
  const bySource1 = new Map(rows1.map((row) => [row.sourceId, row]));
  assert.equal(rows1.some((row) => row.sourceId === ids.terminal), false);
  assert.equal(rows1.every((row) => row.candidateId === `m4-replay:${row.sourceId}`), true);
  assert.equal(rows1.every((row) => row.nodeId === `auto:m4-replay:${row.sourceId}`), true);
  assert.equal(rows1.every((row) => row.alreadyOrganized === false), true);
  assert.equal(bySource1.get(ids.pref).outcome, 'dormant');
  assert.equal(bySource1.get(ids.pref).policyVersion, 'memory-gate-v1');
  assert.equal(bySource1.get(ids.pref).reviewer, 'auto-governor:memory-gate-v1');
  assert.equal(bySource1.get(ids.weak).outcome, 'dormant');
  assert.equal(bySource1.get(ids.experience).outcome, 'dormant');
  assert.equal(bySource1.get(ids.experience).policyVersion, 'experience-gate-v1');
  assert.equal(bySource1.get(ids.experience).threshold.reason, 'insufficient-independent-supports; insufficient-real-outcomes');
  assert.equal(bySource1.get(ids.skill).outcome, 'skipped');
  assert.equal(bySource1.get(ids.skill).reasonCode, 'skill-gate-unavailable');
  assert.equal(bySource1.get(ids.skill).organizerStatus, 'dormant');
  assert.deepEqual(bySource1.get(ids.skill).threshold.rules, ['no-threshold-provider']);

  const dbPath = path.join(runDir, 'dataRoot', 'engram.db');
  const firstNodes = queryDb(dbPath, 'SELECT id, state FROM gam_nodes ORDER BY id');
  assert.deepEqual(firstNodes.map((row) => row.id), [ids.pref, ids.weak, ids.experience, ids.skill].map((id) => `auto:m4-replay:${id}`).sort());
  assert.equal(firstNodes.find((row) => row.id === `auto:m4-replay:${ids.pref}`).state, 'candidate');
  assert.equal(firstNodes.find((row) => row.id === `auto:m4-replay:${ids.weak}`).state, 'candidate');
  assert.equal(firstNodes.find((row) => row.id === `auto:m4-replay:${ids.experience}`).state, 'candidate');
  assert.equal(firstNodes.find((row) => row.id === `auto:m4-replay:${ids.skill}`).state, 'draft');
  assert.equal(firstNodes.some((row) => row.id === `auto:m4-replay:${ids.terminal}`), false);
  assert.equal(queryDb(dbPath, 'SELECT COUNT(*) AS n FROM governance_runs WHERE kind = ? AND status = ?', 'replay', 'succeeded')[0].n, 1);
  const tables = ['gam_nodes', 'gam_edges', 'engram_graph_organize_items', 'engram_graph_organize_audit', 'governance_evidence', 'governance_reviews', 'governance_feedback', 'engram_auto_events', 'engram_auto_candidates', 'engram_auto_batches'];
  const countsBeforeSecond = tableCounts(dbPath, tables);
  assert.equal(countsBeforeSecond.gam_nodes, 4);
  assert.equal(countsBeforeSecond.engram_graph_organize_items, 4);
  assert.equal(countsBeforeSecond.governance_feedback, 0);
  assert.equal(countsBeforeSecond.gam_edges, 0);

  const summary2 = await runReplay({ mode: 'execute', runId: 'fixture-exec', runDir, manifestPath: fixture.manifestPath, snapshotPath: fixture.snapshotPath });
  assert.equal(summary2.status, 'ok');
  assert.equal(summary2.outcomes.total, 4);
  assert.equal(summary2.outcomes.active, 0);
  assert.equal(summary2.outcomes.dormant, 3);
  assert.equal(summary2.outcomes.skipped, 1);
  assert.equal(summary2.outcomes.alreadyOrganized, 4);
  assert.equal(summary2.governanceRun.status, 'succeeded');
  assert.notEqual(summary2.governanceRun.id, summary1.governanceRun.id);
  assert.equal(summary2.governanceRun.stats.alreadyOrganized, 4);
  assert.equal(summary2.governanceRun.stats.newlyProcessed, 0);
  const rows2 = readJsonl(reportPath);
  assert.equal(rows2.length, 4);
  assert.equal(rows2.every((row) => row.alreadyOrganized === true), true);
  assert.deepEqual(rows2.map((row) => row.candidateId), rows1.map((row) => row.candidateId));
  assert.deepEqual(rows2.map((row) => row.nodeId), rows1.map((row) => row.nodeId));
  assert.deepEqual(rows2.map((row) => row.outcome), rows1.map((row) => row.outcome));
  const countsAfterSecond = tableCounts(dbPath, tables);
  assert.deepEqual(countsAfterSecond, countsBeforeSecond, 'second replay must not add nodes, edges, ledger, audit, evidence, reviews or events');
  assert.equal(queryDb(dbPath, 'SELECT COUNT(*) AS n FROM governance_runs WHERE kind = ? AND status = ?', 'replay', 'succeeded')[0].n, 2);
});

test('M4 replay experience evidence policy: one support or missing outcome stays dormant; two supports plus real outcome activates through carry-over', async (t) => {
  const ids = {
    a1: 'a1111111-1111-4111-8111-111111111111',
    a2: 'a2222222-2222-4222-8222-222222222222',
    b1: 'b1111111-1111-4111-8111-111111111111',
    b2: 'b2222222-2222-4222-8222-222222222222',
  };
  const fixture = makeFixture(t, [
    { id: ids.a1, kind: 'experience', payload: { title: '经验 A 初版', text: '经验 A 初版：先测量再决策。' } },
    { id: ids.a2, kind: 'experience', payload: { title: '经验 A 修订', text: '经验 A 修订：先测量再决策并记录结果。' } },
    { id: ids.b1, kind: 'experience', payload: { title: '经验 B 初版', text: '经验 B 初版：保持静态确认与实测分开。' } },
    { id: ids.b2, kind: 'experience', payload: { title: '经验 B 修订', text: '经验 B 修订：保持静态确认、实测与证据分层。' } },
  ]);
  const extractor = {
    id: 'fixture-evidence-extractor',
    policyVersion: 'fixture-evidence-policy',
    extract(context) {
      const envelope = JSON.parse(context.event.text);
      const base = { ...envelope.candidate, sourceRefs: [context.event.eventId] };
      switch (envelope.sourceId) {
        case ids.a1: return { items: [{ ...base, canonicalKey: 'fixture:exp:outcome', independenceKey: 'fixture:key:a1', observedOutcome: 'helped' }] };
        case ids.a2: return { items: [{ ...base, canonicalKey: 'fixture:exp:outcome', independenceKey: 'fixture:key:a2', observedOutcome: null, operation: 'correct' }] };
        case ids.b1: return { items: [{ ...base, canonicalKey: 'fixture:exp:noout', independenceKey: 'fixture:key:b1', observedOutcome: null }] };
        case ids.b2: return { items: [{ ...base, canonicalKey: 'fixture:exp:noout', independenceKey: 'fixture:key:b2', observedOutcome: null, operation: 'correct' }] };
        default: return replayExtractor.extract(context);
      }
    },
  };
  const runDir = path.join(fixture.root, 'run-evidence');
  const summary = await runReplay({ mode: 'execute', runId: 'fixture-evidence', runDir, manifestPath: fixture.manifestPath, snapshotPath: fixture.snapshotPath, extractor });
  assert.equal(summary.status, 'ok');
  assert.equal(summary.outcomes.total, 4);
  assert.equal(summary.outcomes.active, 1);
  assert.equal(summary.outcomes.dormant, 3);
  assert.equal(summary.outcomes.failed, 0);
  const rows = new Map(readJsonl(path.join(runDir, 'run-report.jsonl')).map((row) => [row.sourceId, row]));
  assert.equal(rows.get(ids.a1).outcome, 'dormant');
  assert.equal(rows.get(ids.a1).threshold.reason, 'insufficient-independent-supports');
  assert.deepEqual(rows.get(ids.a1).threshold.rules, []);
  assert.equal(rows.get(ids.a2).outcome, 'active');
  assert.equal(rows.get(ids.a2).policyVersion, 'experience-gate-v1');
  assert.equal(rows.get(ids.a2).threshold.decision, 'active');
  assert.equal(rows.get(ids.a2).threshold.reason, 'two-independent-supports; real-outcome-present');
  assert.deepEqual(rows.get(ids.a2).threshold.rules, []);
  assert.deepEqual(rows.get(ids.a2).supersedes, [`auto:m4-replay:${ids.a1}`]);
  assert.equal(rows.get(ids.b1).outcome, 'dormant');
  assert.equal(rows.get(ids.b2).outcome, 'dormant');
  assert.equal(rows.get(ids.b2).threshold.reason, 'insufficient-real-outcomes');
  assert.deepEqual(rows.get(ids.b2).threshold.rules, []);
  assert.deepEqual(rows.get(ids.b2).supersedes, []);

  const dbPath = path.join(runDir, 'dataRoot', 'engram.db');
  const states = new Map(queryDb(dbPath, 'SELECT id, state FROM gam_nodes').map((row) => [row.id, row.state]));
  assert.equal(states.get(`auto:m4-replay:${ids.a1}`), 'superseded');
  assert.equal(states.get(`auto:m4-replay:${ids.a2}`), 'active');
  assert.equal(states.get(`auto:m4-replay:${ids.b1}`), 'candidate');
  assert.equal(states.get(`auto:m4-replay:${ids.b2}`), 'candidate');
  const newId = `auto:m4-replay:${ids.a2}`;
  const oldId = `auto:m4-replay:${ids.a1}`;
  const newEvidence = queryDb(dbPath, 'SELECT independence_key, stance FROM governance_evidence WHERE node_id = ? ORDER BY independence_key', newId);
  assert.deepEqual(newEvidence.map((row) => [row.independence_key, row.stance]), [
    ['fixture:key:a1', 'supports'], ['fixture:key:a2', 'supports'],
  ]);
  assert.deepEqual(queryDb(dbPath, 'SELECT outcome FROM governance_feedback WHERE node_id = ? ORDER BY outcome', newId).map((row) => row.outcome), ['helped']);
  assert.deepEqual(queryDb(dbPath, 'SELECT outcome FROM governance_feedback WHERE node_id = ? ORDER BY outcome', oldId).map((row) => row.outcome), ['helped']);
  assert.equal(queryDb(dbPath, 'SELECT COUNT(*) AS n FROM gam_edges WHERE from_id = ? AND to_id = ? AND relation = ?', oldId, newId, 'superseded-by')[0].n, 1);
  assert.equal(queryDb(dbPath, 'SELECT COUNT(*) AS n FROM governance_feedback WHERE node_id IN (?, ?)', `auto:m4-replay:${ids.b1}`, `auto:m4-replay:${ids.b2}`)[0].n, 0);
  const b1Evidence = queryDb(dbPath, 'SELECT independence_key FROM governance_evidence WHERE node_id = ?', `auto:m4-replay:${ids.b1}`);
  const b2Evidence = queryDb(dbPath, 'SELECT independence_key FROM governance_evidence WHERE node_id = ?', `auto:m4-replay:${ids.b2}`);
  assert.deepEqual(b2Evidence.map((row) => row.independence_key), ['fixture:key:b2']);
  assert.deepEqual(b1Evidence.map((row) => row.independence_key), ['fixture:key:b1']);
});
