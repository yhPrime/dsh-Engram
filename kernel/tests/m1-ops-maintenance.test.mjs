import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriteActor } from '../persistence/write-actor.js'
import { openWriterConnection, openReadOnly, withImmediateTransaction } from '../persistence/driver.js'
import { primaryDbPath, writeStoreStateAtomic } from '../persistence/paths.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { enqueueSearchIndex, refreshSearchIndex, rebuildSearchIndex, searchDerived, searchIndexStatus, runSearchIndexChunk } from '../persistence/maintenance.js'

function tmpDir(prefix = 'engram-m1ops-fts-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
// Deferred, ordered cleanup: test-level t.after hooks close actors/read connections first;
// this file-level hook then removes every temp dir with Windows retries (never hides leftovers).
const cleanupDirs = new Set()
after(() => {
  const failed = []
  for (const dir of cleanupDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch (error) { if (fs.existsSync(dir)) failed.push(dir + ': ' + error.code) }
  }
  cleanupDirs.clear()
  if (failed.length) throw new Error('m1-ops temp cleanup failed: ' + failed.join(', '))
})
function rm(dir) { cleanupDirs.add(dir) }
async function fixture(t) {
  const dataDir = tmpDir()
  t.after(() => rm(dataDir))
  const bootDb = openWriterConnection(primaryDbPath(dataDir))
  try { migrateDatabase(bootDb, { appliedBy: 'm1-ops-fixture' }) } finally { bootDb.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const actor = await openWriteActor({ dataDir, actor: 'm1-ops-fts-test', actorId: 'm1-ops-fts-test', allowTestHooks: true })
  t.after(async () => { try { await actor.close() } catch {} })
  return { dataDir, actor }
}
function withRawWrite(dataDir, fn) { const db = openWriterConnection(primaryDbPath(dataDir)); try { return withImmediateTransaction(db, () => fn(db)) } finally { db.close() } }
function withRead(dataDir, fn) { const db = openReadOnly(primaryDbPath(dataDir)); try { return fn(db) } finally { db.close() } }
function ftsDump(dataDir, table = 'search_fts_trigram') { return withRead(dataDir, (db) => db.prepare('SELECT doc_kind, doc_id, title, body FROM ' + table + ' ORDER BY doc_kind, doc_id').all().map((r) => ({ docKind: r.doc_kind, docId: r.doc_id, title: r.title, body: r.body }))) }
function putAtom(actor, statement, key, extra = {}) { return actor.putNode({ granularity: 'atomic', kind: 'fact', statement, idempotencyKey: key, ...extra }) }

test('FTS rebuild: explicit trigram/unicode tokenizers, real CJK + English behavior, watermark/status', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const zh = await putAtom(actor, '忆痕记忆自主迁移需要中文分词和索引', 'zh-1')
  const en = await putAtom(actor, 'Memory migration needs incremental FTS indexing', 'en-1')
  const theme = await actor.putNode({ granularity: 'theme', title: 'project alpha', cSum: 'A theme summary for searchable milestones', idempotencyKey: 'theme-1' })
  assert.ok((await actor.stats()).ops.includes('search.refresh'))
  const before = await actor.request({ op: 'search.status', payload: {} })
  assert.equal(before.tokenizers.trigram.ready, false)
  assert.equal(before.stale, true)
  // Refresh on a never-built index is explicitly skipped (and does not claim ready).
  const skipped = await actor.request({ op: 'search.refresh', priority: 'maintenance', payload: { tokenizer: 'trigram', batchLimit: 10 } })
  assert.equal(skipped.skipped, true); assert.equal(skipped.reason, 'index-not-ready'); assert.equal(skipped.hasMore, false)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '自主迁移' }); assert.equal(r.ready, false); assert.equal(r.stale, true); assert.deepEqual(r.hits, []) })
  const rebuilt = await rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 2 })
  assert.equal(rebuilt.ok, true); assert.equal(rebuilt.docCount, 3); assert.equal(rebuilt.tokenizer, 'both'); assert.ok(rebuilt.batches >= 4); assert.equal(rebuilt.indexedSeq, rebuilt.baseSeq)
  assert.ok(rebuilt.builtAt); assert.match(rebuilt.generation, /^sr_/)
  const status = searchIndexStatus(dataDir)
  assert.equal(status.pendingJobs, 0); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.ready, true); assert.equal(status.tokenizers.unicode.ready, true)
  assert.equal(status.tokenizers.trigram.indexedSeq, status.latestSeq); assert.equal(status.tokenizers.trigram.docCount, 3); assert.equal(status.tokenizers.trigram.tokenizerVersion, 'fts5-trigram-v1')
  assert.equal(status.tokenizers.unicode.tokenizerVersion, 'fts5-unicode61-v1'); assert.equal(status.tokenizers.unicode.lastError, null)
  const dump = ftsDump(dataDir); assert.equal(dump.length, 3); assert.ok(dump.some((d) => d.docId === zh.nodeId && d.body.includes('忆痕')), 'atomic node is indexed by its statement text'); assert.ok(dump.some((d) => d.docId === theme.nodeId && d.title === 'project alpha'))
  withRead(dataDir, (db) => {
    const zhT = searchDerived(db, { tokenizer: 'trigram', query: '自主迁移' })
    assert.equal(zhT.ready, true); assert.equal(zhT.stale, false); assert.equal(zhT.hits[0].docId, zh.nodeId); assert.equal(zhT.hits[0].docKind, 'gam_node'); assert.ok(zhT.hits[0].snippet.includes('自主迁移'))
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'migration' }).hits[0].docId, en.nodeId)
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'summary' }).hits[0].docId, theme.nodeId, 'theme cSum text is indexed')
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '记忆', limit: 10 }).hits.length, 0, 'trigram needs >= 3 characters (2-char CJK query is not a hit)')
    // unicode61 does not segment continuous CJK: substring query misses, exact full token matches.
    assert.equal(searchDerived(db, { tokenizer: 'unicode', query: '自主迁移' }).hits.length, 0, 'unicode61 does not pretend to segment continuous Chinese')
    assert.equal(searchDerived(db, { tokenizer: 'unicode', query: '忆痕记忆自主迁移需要中文分词和索引' }).hits[0].docId, zh.nodeId)
    const enU = searchDerived(db, { tokenizer: 'unicode', query: 'incremental' })
    assert.equal(enU.hits[0].docId, en.nodeId); assert.equal(enU.tokenizer, 'unicode'); assert.equal(enU.tokenizerVersion, 'fts5-unicode61-v1')
    assert.equal(searchDerived(db, { tokenizer: 'unicode', query: 'grat' }).hits.length, 0, 'unicode61 is word-token, not substring')
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'migration', docKind: 'experience' }).hits.length, 0)
    assert.throws(() => searchDerived(db, { query: 'migration' }), /tokenizer/i)
    assert.throws(() => searchDerived(db, { tokenizer: 'unicode', query: '   ' }), /non-empty query/)
  })
})

test('FTS incremental add/update via GAM change_feed: stale watermark, chunked catch-up, full rebuild projection equal', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const baseA = await putAtom(actor, '初始事实：记忆系统基线稳定', 'base-a')
  const baseB = await putAtom(actor, 'Baseline fact about durable storage', 'base-b')
  const built = await rebuildSearchIndex(actor, { tokenizer: 'both', batchLimit: 1 })
  assert.equal(built.docCount, 2)
  const oldSeq = searchIndexStatus(dataDir).latestSeq
  const added = await putAtom(actor, '新增事实：量子海豚频率是 424242', 'add-1')
  let status = searchIndexStatus(dataDir)
  assert.ok(status.latestSeq > oldSeq); assert.equal(status.tokenizers.trigram.indexedSeq, oldSeq); assert.equal(status.stale, true); assert.equal(status.tokenizers.unicode.stale, true)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '量子海豚' }); assert.equal(r.stale, true); assert.equal(r.ready, true); assert.equal(r.hits.length, 0); assert.ok(r.indexedSeq < r.latestSeq) })
  const refreshed = await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 1 })
  assert.equal(refreshed.ok, true); assert.equal(refreshed.skipped, false); assert.equal(refreshed.processed.feedRows, 1); assert.equal(refreshed.processed.docs, 1); assert.equal(refreshed.hasMore, false)
  status = searchIndexStatus(dataDir); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.indexedSeq, status.latestSeq); assert.equal(status.tokenizers.trigram.docCount, 3)
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '量子海豚' }).hits[0].docId, added.nodeId); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '量子海豚' }).stale, false); assert.equal(searchDerived(db, { tokenizer: 'unicode', query: '量子海豚频率是' }).hits[0].docId, added.nodeId) })
  // Update same node => no duplicate doc, old text gone, doc_count stable.
  const updated = await putAtom(actor, '已更新：量子海豚频率改为 999999', 'update-1', { nodeId: added.nodeId })
  assert.equal(updated.version, 2)
  assert.equal(searchIndexStatus(dataDir).stale, true)
  await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 10 })
  status = searchIndexStatus(dataDir); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.docCount, 3)
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '424242' }).hits.length, 0); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '999999' }).hits[0].docId, added.nodeId); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '999999' }).hits.length, 1) })
  const incT = ftsDump(dataDir, 'search_fts_trigram'); const incU = ftsDump(dataDir, 'search_fts_unicode')
  const again = await rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 5 })
  assert.equal(again.docCount, 3)
  assert.deepEqual(ftsDump(dataDir, 'search_fts_trigram'), incT); assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), incU)
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '999999' }).hits[0].docId, added.nodeId); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '初始事实' }).hits[0].docId, baseA.nodeId); assert.equal(searchDerived(db, { tokenizer: 'unicode', query: 'durable' }).hits[0].docId, baseB.nodeId) })
})

function insertExperience(db, row) {
  db.prepare("INSERT INTO experience_index(id, type_name, family, intent, action, labels_json, context_json, last_seen_at, source_file, source_line, source_row_hash, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(row.id, row.type_name || '测试经验', row.family || '验证', row.intent, row.action || '', row.labels_json || '[]', row.context_json || '[]', '2026-12-18T00:00:00.000Z', 'scratch.jsonl', 1, 'rowhash-' + row.id, '2026-12-18T00:00:00.000Z')
}
function insertSkill(db, row) {
  db.prepare("INSERT INTO skill_index(skill_dir, skill_id, name, type_name, description, manifest_path, manifest_hash, skill_md_path, skill_md_hash, source_dir, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(row.dir, row.skillId, row.name, row.type_name || '技能', row.description, 'skills/' + row.dir + '/skill.json', 'mh-' + row.dir, 'skills/' + row.dir + '/SKILL.md', 'sh-' + row.dir, 'skills/' + row.dir, '2026-12-18T00:00:00.000Z')
}

test('FTS durable outbox: experience/skill enqueue in same transaction as source write; add, update, delete, batched catch-up; equal to rebuild', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const g = await putAtom(actor, '基础图谱节点：普通条目', 'base-g')
  await rebuildSearchIndex(actor, { tokenizer: 'both', batchLimit: 2 })
  const expJob = withRawWrite(dataDir, (db) => {
    insertExperience(db, { id: 'exp_1', intent: '长期记忆经验：沉淀可复用的做法', action: 'enqueue and index in maintenance', labels_json: '["中文标签"]' })
    const first = enqueueSearchIndex(db, 'experience', 'exp_1'); const second = enqueueSearchIndex(db, 'experience_index', 'exp_1')
    assert.equal(first.enqueued, true); assert.equal(second.enqueued, false); assert.equal(second.jobId, first.jobId)
    // Rollback path: enqueue is part of the caller transaction.
    try { withImmediateTransaction(db, () => {}) } catch {}
    return first
  })
  const skillJobs = withRawWrite(dataDir, (db) => {
    insertSkill(db, { dir: 'restore-drill', skillId: 'sk-restore', name: '离线恢复演练', description: 'Verify backup then restore with 离线恢复安全检查' })
    insertSkill(db, { dir: 'zh-index', skillId: 'sk-index', name: '索引维护', description: 'Incremental FTS indexing for long-term memory' })
    return [enqueueSearchIndex(db, 'skill', 'restore-drill'), enqueueSearchIndex(db, 'skill_index', 'zh-index')]
  })
  assert.equal(expJob.enqueued, true); assert.equal(skillJobs.every((j) => j.enqueued), true)
  // Atomic enqueue: a rolled-back caller transaction must not leave a queued job.
  withRawWrite(dataDir, (db) => {
    db.prepare('SAVEPOINT sp').run()
    try {
      insertExperience(db, { id: 'exp_rolled_back', intent: '不应发布' }); enqueueSearchIndex(db, 'experience', 'exp_rolled_back')
      db.prepare('ROLLBACK TO sp').run(); db.prepare('RELEASE sp').run()
    } catch (e) { db.prepare('ROLLBACK TO sp').run(); db.prepare('RELEASE sp').run(); throw e }
  })
  let status = searchIndexStatus(dataDir)
  assert.equal(status.pendingJobs, 3); assert.equal(status.stale, true); assert.equal(status.latestSeq, status.tokenizers.trigram.indexedSeq, 'no new GAM feed events: staleness comes from dirty jobs')
  assert.equal(withRead(dataDir, (db) => db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE kind=? AND status=?').get('search.index', 'queued').n), 3, 'rolled-back outbox row is gone')
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '离线恢复' }).hits.length, 0) })
  const readEnqueueError = withRead(dataDir, (db) => { try { enqueueSearchIndex(db, 'skill', 'restore-drill'); return null } catch (e) { return e } })
  assert.ok(readEnqueueError instanceof Error, 'enqueue must refuse a non-transactional connection'); assert.match(readEnqueueError.message, /transaction/i)
  // One job per chunk when batchLimit=1; wrapper yields via maintenance-priority actor requests.
  const first = await actor.request({ op: 'search.refresh', priority: 'maintenance', payload: { tokenizer: 'both', batchLimit: 1 } })
  assert.equal(first.processed.jobs, 1); assert.equal(first.hasMore, true)
  const caughtUp = await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 1 })
  assert.equal(caughtUp.processed.jobs, 2); assert.equal(caughtUp.hasMore, false)
  status = searchIndexStatus(dataDir); assert.equal(status.pendingJobs, 0); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.docCount, 4)
  withRead(dataDir, (db) => {
    const r1 = searchDerived(db, { tokenizer: 'trigram', query: '长期记忆经验' }); assert.equal(r1.hits[0].docId, 'exp_1'); assert.equal(r1.hits[0].docKind, 'experience'); assert.equal(r1.stale, false)
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '离线恢复' }).hits[0].docId, 'restore-drill')
    assert.equal(searchDerived(db, { tokenizer: 'unicode', query: 'Incremental' }).hits[0].docId, 'zh-index')
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '不存在的词XYZ' }).hits.length, 0)
  })
  // Update experience row + re-arm same durable job.
  const requeued = withRawWrite(dataDir, (db) => {
    db.prepare('UPDATE experience_index SET intent=? WHERE id=?').run('更新后的经验：冷档恢复与取证', 'exp_1')
    const r = enqueueSearchIndex(db, 'experience', 'exp_1'); assert.equal(r.requeued, true); assert.equal(r.jobId, expJob.jobId); return r
  })
  assert.equal(requeued.requeued, true); assert.equal(searchIndexStatus(dataDir).stale, true)
  await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 10 })
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '长期记忆经验' }).hits.length, 0); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '冷档恢复' }).hits[0].docId, 'exp_1'); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '冷档恢复' }).hits.length, 1) })
  assert.equal(searchIndexStatus(dataDir).tokenizers.trigram.docCount, 4)
  // Delete experience + one skill, enqueue tombstones in the same tx; deleted docs disappear from both tables.
  withRawWrite(dataDir, (db) => {
    db.prepare('DELETE FROM experience_index WHERE id=?').run('exp_1'); enqueueSearchIndex(db, 'experience', 'exp_1')
    db.prepare('DELETE FROM skill_index WHERE skill_dir=?').run('zh-index'); enqueueSearchIndex(db, 'skill', 'zh-index')
  })
  assert.equal(searchIndexStatus(dataDir).pendingJobs, 2)
  await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 10 })
  status = searchIndexStatus(dataDir); assert.equal(status.pendingJobs, 0); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.docCount, 2)
  withRead(dataDir, (db) => {
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '冷档恢复' }).hits.length, 0)
    assert.equal(searchDerived(db, { tokenizer: 'unicode', query: 'Incremental' }).hits.length, 0)
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '离线恢复' }).hits[0].docId, 'restore-drill', 'other skill retained')
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '普通条目' }).hits[0].docId, g.nodeId, 'GAM doc retained')
  })
  const incT = ftsDump(dataDir, 'search_fts_trigram'); const incU = ftsDump(dataDir, 'search_fts_unicode')
  const rebuilt = await rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 1 })
  assert.equal(rebuilt.docCount, 2)
  assert.deepEqual(ftsDump(dataDir, 'search_fts_trigram'), incT); assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), incU)
})

test('FTS incremental failure: whole batch rolls back, watermark unchanged, last_error recorded; retry resumes and equals rebuild', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const base = await putAtom(actor, '基线文档：稳定可查', 'base')
  const built = await rebuildSearchIndex(actor, { tokenizer: 'trigram', batchLimit: 10 })
  const baseSeq = built.indexedSeq
  const good = await putAtom(actor, '故障恢复批次：先写成功文档 ALPHAGOOD', 'good')
  const bad = await putAtom(actor, '故障注入：阻断文档 OMEGABAD', 'bad')
  assert.equal(searchIndexStatus(dataDir).tokenizers.trigram.indexedSeq, baseSeq)
  // FTS virtual tables cannot carry triggers; inject a real SQLite failure on the final state-advance UPDATE of the batch, after the FTS rows were written inside the same transaction.
  withRawWrite(dataDir, (db) => { db.prepare("CREATE TRIGGER test_fail_state_update BEFORE UPDATE ON search_index_state WHEN NEW.last_error IS NULL AND OLD.last_error IS NULL AND NEW.indexed_seq > OLD.indexed_seq BEGIN SELECT RAISE(ABORT, 'TEST_INJECTED_FTS_FAILURE'); END").run() })
  await assert.rejects(() => refreshSearchIndex(actor, { tokenizer: 'trigram', batchLimit: 10 }), /TEST_INJECTED_FTS_FAILURE/)
  let status = searchIndexStatus(dataDir)
  assert.equal(status.tokenizers.trigram.indexedSeq, baseSeq, 'failed batch advanced no watermark')
  assert.equal(status.tokenizers.trigram.ready, true, 'existing built index remains usable')
  assert.match(status.tokenizers.trigram.lastError, /TEST_INJECTED_FTS_FAILURE/)
  assert.equal(status.stale, true)
  withRead(dataDir, (db) => {
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'ALPHAGOOD' }).hits.length, 0, 'earlier doc in failed batch was rolled back too')
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'OMEGABAD' }).hits.length, 0)
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '稳定可查' }).hits[0].docId, base.nodeId, 'old documents untouched')
    const dump = ftsDump(dataDir); assert.equal(dump.length, 1)
  })
  withRawWrite(dataDir, (db) => db.prepare('DROP TRIGGER test_fail_state_update').run())
  const resumed = await refreshSearchIndex(actor, { tokenizer: 'trigram', batchLimit: 10 })
  assert.equal(resumed.skipped, false); assert.equal(resumed.processed.feedRows, 2); assert.equal(resumed.processed.docs, 2)
  status = searchIndexStatus(dataDir)
  // Only trigram was built here: it is fresh, while the overall status stays stale because unicode61 has never been built.
  assert.equal(status.tokenizers.trigram.stale, false); assert.equal(status.stale, true); assert.equal(status.tokenizers.unicode.ready, false)
  assert.equal(status.tokenizers.trigram.lastError, null); assert.equal(status.tokenizers.trigram.indexedSeq, status.latestSeq); assert.equal(status.tokenizers.trigram.docCount, 3)
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'ALPHAGOOD' }).hits[0].docId, good.nodeId); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: 'OMEGABAD' }).hits[0].docId, bad.nodeId) })
  const inc = ftsDump(dataDir); await rebuildSearchIndex(actor, { tokenizer: 'trigram', batchLimit: 1 }); assert.deepEqual(ftsDump(dataDir), inc)
})

test('FTS rebuild visibility + generation guard: half-built index is not queryable; writes during rebuild remain stale and replay to equality', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const baseA = await putAtom(actor, '重建基线一：旧索引内容', 'rb-b1')
  const baseB = await putAtom(actor, '重建基线二：第二条基线', 'rb-b2')
  const begin = await actor.request({ op: 'search.rebuildBegin', priority: 'maintenance', payload: { tokenizer: 'both' } })
  assert.match(begin.generation, /^sr_/)
  let status = searchIndexStatus(dataDir)
  assert.equal(status.tokenizers.trigram.ready, false); assert.equal(status.tokenizers.unicode.ready, false); assert.equal(status.stale, true)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '重建基线' }); assert.equal(r.ready, false); assert.equal(r.stale, true); assert.deepEqual(r.hits, []) })
  const first = await actor.request({ op: 'search.rebuildBatch', priority: 'maintenance', payload: { tokenizer: 'both', generation: begin.generation, phase: 'gam', cursor: null, batchLimit: 1 } })
  assert.equal(first.processed, 1); assert.equal(first.done, false); assert.ok(first.nextCursor)
  assert.equal(ftsDump(dataDir, 'search_fts_trigram').length, 1, 'one row is physically present in the derived table')
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '重建基线' }); assert.equal(r.ready, false); assert.deepEqual(r.hits, [], 'a half-built index must never answer as if complete') })
  // Stale / mismatched callers cannot write into the active generation.
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'both', generation: 'sr_bogus', phase: 'gam', cursor: null, batchLimit: 1 } }), /stale rebuild generation/)
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: begin.generation, phase: 'gam', cursor: null, batchLimit: 1 } }), /no active rebuild/)
  await assert.rejects(() => actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'both', generation: 'sr_bogus' } }), /stale rebuild generation/)
  const added = await putAtom(actor, '并发写入：重建期间新增事实 NEWDURINGBUILD', 'rb-during')
  status = searchIndexStatus(dataDir)
  assert.equal(status.tokenizers.trigram.indexedSeq, begin.baseSeq); assert.ok(status.latestSeq > begin.baseSeq); assert.equal(status.tokenizers.trigram.ready, false)
  let cursor = first.nextCursor
  for (;;) {
    const res = await actor.request({ op: 'search.rebuildBatch', priority: 'maintenance', payload: { tokenizer: 'both', generation: begin.generation, phase: 'gam', cursor, batchLimit: 1 } })
    if (res.done) break
    cursor = res.nextCursor
  }
  for (const phase of ['experience', 'skill']) {
    const res = await actor.request({ op: 'search.rebuildBatch', priority: 'maintenance', payload: { tokenizer: 'both', generation: begin.generation, phase, cursor: null, batchLimit: 10 } })
    assert.equal(res.processed, 0); assert.equal(res.done, true)
  }
  const finish = await actor.request({ op: 'search.rebuildFinish', priority: 'maintenance', payload: { tokenizer: 'both', generation: begin.generation } })
  assert.equal(finish.indexedSeq, begin.baseSeq, 'finish keeps the begin-time feed watermark'); assert.ok(finish.docCount >= 2 && finish.docCount <= 3)
  status = searchIndexStatus(dataDir)
  assert.ok(status.latestSeq > begin.baseSeq); assert.equal(status.stale, true); assert.equal(status.tokenizers.trigram.ready, true); assert.equal(status.tokenizers.trigram.stale, true)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '重建基线' }); assert.equal(r.ready, true); assert.equal(r.stale, true); assert.ok(r.hits.length >= 2); assert.ok(r.indexedSeq < r.latestSeq) })
  await assert.rejects(() => actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'both', generation: begin.generation } }), /no active rebuild/)
  // Replay the one write that raced the rebuild; upsert-by-id makes this idempotent even if the scan already saw it.
  const caught = await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 10 })
  assert.equal(caught.skipped, false); assert.equal(caught.processed.feedRows, 1); assert.equal(caught.processed.docs, 1)
  status = searchIndexStatus(dataDir)
  assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.stale, false); assert.equal(status.tokenizers.unicode.stale, false); assert.equal(status.tokenizers.trigram.docCount, 3); assert.equal(status.tokenizers.unicode.docCount, 3)
  withRead(dataDir, (db) => {
    const r = searchDerived(db, { tokenizer: 'trigram', query: 'NEWDURINGBUILD' }); assert.equal(r.stale, false); assert.equal(r.hits.length, 1); assert.equal(r.hits[0].docId, added.nodeId)
    assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '重建基线' }).hits.length, 2)
    assert.ok(searchDerived(db, { tokenizer: 'trigram', query: '重建基线' }).hits.some((h) => h.docId === baseA.nodeId)); assert.ok(searchDerived(db, { tokenizer: 'trigram', query: '重建基线' }).hits.some((h) => h.docId === baseB.nodeId))
  })
  const incT = ftsDump(dataDir, 'search_fts_trigram'); const incU = ftsDump(dataDir, 'search_fts_unicode')
  await rebuildSearchIndex(actor, { tokenizer: 'both', batchLimit: 1 })
  assert.deepEqual(ftsDump(dataDir, 'search_fts_trigram'), incT); assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), incU)
})

test('FTS rebuild ownership + completeness gate: no premature finish, no cross-generation clobber, abort does not publish, concurrent callers get BUSY', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const a = await putAtom(actor, '重建项目甲：阿尔法海洋记忆', 'own-a')
  const b = await putAtom(actor, '重建项目乙：贝塔森林记忆', 'own-b')
  const c = await putAtom(actor, '重建项目丙：伽马天空记忆', 'own-c')
  const initial = await rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 2 })
  assert.equal(initial.docCount, 3); assert.equal(initial.docKinds.gam_node, 3)
  const baseT = ftsDump(dataDir, 'search_fts_trigram'); const baseU = ftsDump(dataDir, 'search_fts_unicode')
  const base = searchIndexStatus(dataDir); assert.equal(base.stale, false); assert.equal(base.tokenizers.unicode.docCount, 3)
  const isCode = (code, re) => (err) => { assert.equal(err.code, code, err.message); if (re) assert.match(err.message, re); return true }
  // Start a small rebuild, scan exactly one of three documents, then try to finish it. It must not publish.
  const first = await actor.request({ op: 'search.rebuildBegin', priority: 'maintenance', payload: { tokenizer: 'trigram' } })
  await assert.rejects(() => actor.request({ op: 'search.rebuildBegin', payload: { tokenizer: 'both' } }), isCode('SEARCH_REBUILD_BUSY', /already active/))
  let status = searchIndexStatus(dataDir)
  assert.equal(status.tokenizers.trigram.ready, false); assert.equal(status.tokenizers.trigram.stale, true)
  assert.equal(status.tokenizers.unicode.ready, true, 'a refused concurrent begin must not disturb another tokenizer'); assert.equal(status.tokenizers.unicode.docCount, 3)
  assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), baseU)
  const one = await actor.request({ op: 'search.rebuildBatch', priority: 'maintenance', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'gam', cursor: null, batchLimit: 1 } })
  assert.equal(one.processed, 1); assert.equal(one.done, false); assert.equal(ftsDump(dataDir, 'search_fts_trigram').length, 1)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '重建项目', limit: 20 }); assert.equal(r.ready, false); assert.deepEqual(r.hits, []) })
  await assert.rejects(() => actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'trigram', generation: first.generation } }), isCode('SEARCH_REBUILD_INCOMPLETE', /has not completed its ordered scan/))
  status = searchIndexStatus(dataDir); assert.equal(status.tokenizers.trigram.ready, false, 'premature finish left the index hidden'); assert.equal(status.tokenizers.trigram.builtAt, null)
  // Lost/duplicated/skipped/reversed progress cannot be papered over by a caller.
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'gam', cursor: 'not-the-returned-cursor', batchLimit: 2 } }), isCode('SEARCH_REBUILD_INCOMPLETE', /cursor does not continue/))
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'gam', cursor: null, batchLimit: 2 } }), isCode('SEARCH_REBUILD_INCOMPLETE', /cursor does not continue/))
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'experience', cursor: null, batchLimit: 2 } }), isCode('SEARCH_REBUILD_INCOMPLETE', /out-of-order rebuild phase/))
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'both', generation: first.generation, phase: 'gam', cursor: one.nextCursor, batchLimit: 2 } }), isCode('STORE_BAD_REQUEST', /no active rebuild/))
  await assert.rejects(() => actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: 'sr_not-the-owner', phase: 'gam', cursor: one.nextCursor, batchLimit: 2 } }), isCode('STORE_BAD_REQUEST', /stale rebuild generation/))
  assert.equal(ftsDump(dataDir, 'search_fts_trigram').length, 1, 'rejected attempts left the physical partial state untouched')
  // Exhaust the gam phase. Empty experience/skill phases still need explicit ordered completion before finish.
  const rest = await actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'gam', cursor: one.nextCursor, batchLimit: 2 } })
  assert.equal(rest.processed, 2); assert.equal(rest.done, true); assert.equal(rest.nextCursor, c.nodeId)
  await assert.rejects(() => actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'trigram', generation: first.generation } }), isCode('SEARCH_REBUILD_INCOMPLETE', /phase experience has not completed/))
  const exp = await actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'experience', cursor: null, batchLimit: 10 } })
  assert.equal(exp.processed, 0); assert.equal(exp.done, true); assert.equal(exp.nextCursor, null)
  await assert.rejects(() => actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'trigram', generation: first.generation } }), isCode('SEARCH_REBUILD_INCOMPLETE', /phase skill has not completed/))
  const skill = await actor.request({ op: 'search.rebuildBatch', payload: { tokenizer: 'trigram', generation: first.generation, phase: 'skill', cursor: null, batchLimit: 10 } })
  assert.equal(skill.done, true); assert.equal(skill.processed, 0)
  const done = await actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'trigram', generation: first.generation } })
  assert.equal(done.indexedSeq, first.baseSeq); assert.equal(done.docCount, 3); assert.deepEqual(done.docKinds, { gam_node: 3, experience: 0, skill: 0 })
  status = searchIndexStatus(dataDir); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.ready, true); assert.equal(status.tokenizers.trigram.docCount, 3)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '重建项目', limit: 20 }); assert.equal(r.ready, true); assert.equal(r.stale, false); assert.deepEqual(new Set(r.hits.map((h) => h.docId)), new Set([a.nodeId, b.nodeId, c.nodeId])) })
  // A second owner cannot clear the other tokenizer or hijack the first generation; abort never publishes.
  const second = await actor.request({ op: 'search.rebuildBegin', payload: { tokenizer: 'trigram' } })
  await assert.rejects(() => rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 2 }), isCode('SEARCH_REBUILD_BUSY', /already active/))
  status = searchIndexStatus(dataDir); assert.equal(status.tokenizers.unicode.ready, true); assert.equal(status.tokenizers.unicode.docCount, 3); assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), baseU)
  assert.equal(status.tokenizers.trigram.ready, false)
  await assert.rejects(() => actor.request({ op: 'search.rebuildAbort', payload: { tokenizer: 'trigram', generation: 'sr_wrong' } }), isCode('STORE_BAD_REQUEST', /cannot abort another generation/))
  const aborted = await actor.request({ op: 'search.rebuildAbort', payload: { tokenizer: 'trigram', generation: second.generation, reason: 'ownership test' } })
  assert.equal(aborted.ok, true); assert.equal(aborted.aborted, true); assert.equal(aborted.published, false); assert.equal(aborted.ready, false)
  status = searchIndexStatus(dataDir); assert.equal(status.tokenizers.trigram.ready, false, 'aborted partial remains unpublished'); assert.equal(status.tokenizers.unicode.ready, true); assert.equal(status.tokenizers.unicode.docCount, 3)
  withRead(dataDir, (db) => assert.deepEqual(searchDerived(db, { tokenizer: 'trigram', query: '重建项目', limit: 20 }).hits, []))
  await assert.rejects(() => actor.request({ op: 'search.rebuildFinish', payload: { tokenizer: 'trigram', generation: second.generation } }), isCode('STORE_BAD_REQUEST', /no active rebuild/))
  await assert.rejects(() => actor.request({ op: 'search.rebuildAbort', payload: { tokenizer: 'trigram' } }), isCode('STORE_BAD_REQUEST', /no active rebuild to abort/))
  // Concurrent low-level begin calls: exactly one owns the rebuild, the other is typed BUSY.
  const settled = await Promise.allSettled([actor.request({ op: 'search.rebuildBegin', payload: { tokenizer: 'trigram' } }), actor.request({ op: 'search.rebuildBegin', payload: { tokenizer: 'both' } })])
  const winners = settled.filter((r) => r.status === 'fulfilled'); const losers = settled.filter((r) => r.status === 'rejected')
  assert.equal(winners.length, 1); assert.equal(losers.length, 1); assert.equal(losers[0].reason.code, 'SEARCH_REBUILD_BUSY'); assert.equal(winners[0].value.tokenizer, 'trigram')
  assert.equal(searchIndexStatus(dataDir).tokenizers.unicode.docCount, 3); assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), baseU)
  const ownAbort = await actor.request({ op: 'search.rebuildAbort', payload: { tokenizer: 'trigram', generation: winners[0].value.generation } }); assert.equal(ownAbort.aborted, true)
  // Two public drivers racing: one completes the rebuild, the other fails BUSY without aborting or corrupting it.
  const rebuilt = await Promise.allSettled([rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 1 }), rebuildSearchIndex({ actor, tokenizer: 'trigram', batchLimit: 1 })])
  const okRuns = rebuilt.filter((r) => r.status === 'fulfilled'); const busyRuns = rebuilt.filter((r) => r.status === 'rejected')
  assert.equal(okRuns.length, 1); assert.equal(busyRuns.length, 1); assert.equal(busyRuns[0].reason.code, 'SEARCH_REBUILD_BUSY')
  assert.equal(okRuns[0].value.tokenizer, 'both'); assert.equal(okRuns[0].value.docCount, 3)
  status = searchIndexStatus(dataDir); assert.equal(status.stale, false); assert.equal(status.tokenizers.trigram.ready, true); assert.equal(status.tokenizers.unicode.ready, true); assert.equal(status.tokenizers.trigram.docCount, 3); assert.equal(status.tokenizers.unicode.docCount, 3)
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '重建项目', limit: 20 }).hits.length, 3); assert.equal(searchDerived(db, { tokenizer: 'unicode', query: '伽马天空记忆' }).hits[0].docId, c.nodeId); assert.equal(searchDerived(db, { tokenizer: 'unicode', query: '记忆' }).hits.length, 0, 'unicode61 still does not segment continuous CJK') })
  assert.deepEqual(ftsDump(dataDir, 'search_fts_trigram'), baseT); assert.deepEqual(ftsDump(dataDir, 'search_fts_unicode'), baseU)
})

test('FTS zero-change refresh preserves healthy doc_count (no phantom empty index); later real deletes recompute accurately', async (t) => {
  const { dataDir, actor } = await fixture(t)
  const nodes = []
  for (let i = 0; i < 12; i++) nodes.push(await putAtom(actor, '稳定事实第' + i + '条：持久记忆索引条目', 'zero-' + i))
  const built = await rebuildSearchIndex({ actor, tokenizer: 'both', batchLimit: 5 }); assert.equal(built.docCount, 12)
  const before = searchIndexStatus(dataDir); assert.equal(before.tokenizers.trigram.docCount, 12); assert.equal(before.tokenizers.unicode.docCount, 12); assert.equal(before.stale, false)
  const zero = await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 100 })
  assert.equal(zero.skipped, false); assert.equal(zero.processed.feedRows, 0); assert.equal(zero.processed.jobs, 0); assert.equal(zero.processed.docs, 0); assert.equal(zero.hasMore, false)
  let status = searchIndexStatus(dataDir)
  assert.equal(status.tokenizers.trigram.docCount, 12, 'zero-change refresh must not reset doc_count to zero'); assert.equal(status.tokenizers.unicode.docCount, 12)
  assert.equal(status.tokenizers.trigram.ready, true); assert.equal(status.tokenizers.trigram.stale, false); assert.equal(status.tokenizers.trigram.builtAt, before.tokenizers.trigram.builtAt); assert.equal(status.tokenizers.trigram.lastError, null)
  assert.equal(status.stale, false); assert.equal(status.pendingJobs, 0)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '稳定事实', limit: 20 }); assert.equal(r.ready, true); assert.equal(r.stale, false); assert.equal(r.hits.length, 12); assert.equal(r.hits[0].snippet.includes('稳定事实'), true) })
  // Single-tokenizer refresh and a second no-op pass are stable too.
  const zeroT = await actor.request({ op: 'search.refresh', payload: { tokenizer: 'trigram', batchLimit: 100 } }); assert.equal(zeroT.processed.feedRows, 0); assert.equal(zeroT.docCount, 12)
  const zeroAgain = await refreshSearchIndex(actor, { tokenizer: 'trigram', batchLimit: 100 }); assert.equal(zeroAgain.processed.feedRows, 0)
  status = searchIndexStatus(dataDir); assert.equal(status.tokenizers.trigram.docCount, 12); assert.equal(status.tokenizers.unicode.docCount, 12)
  // Contrast: an actual document deletion must still recompute the real count.
  const temp = await putAtom(actor, '稳定事实第X条：待删除的临时条目', 'zero-temp'); const tempId = temp.nodeId
  await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 100 })
  status = searchIndexStatus(dataDir); assert.equal(status.tokenizers.trigram.docCount, 13)
  withRead(dataDir, (db) => { const r = searchDerived(db, { tokenizer: 'trigram', query: '待删除的临时条目', limit: 20 }); assert.equal(r.hits.length, 1); assert.equal(r.hits[0].docId, tempId) })
  withRawWrite(dataDir, (db) => {
    db.prepare('DELETE FROM gam_nodes WHERE node_id=?').run(tempId)
    db.prepare("INSERT INTO change_feed(seq, tx_id, entity_kind, entity_id, revision, op, actor_kind, actor_id, occurred_at, payload_hash, prev_hash, entry_hash) VALUES ((SELECT COALESCE(MAX(seq),0)+1 FROM change_feed), 'tx-zero-delete', 'gam_node', ?, 99, 'delete', 'system', 'zero-change-test', ?, 'test-payload', 'test-prev', 'test-entry')").run(tempId, new Date().toISOString())
  })
  await refreshSearchIndex(actor, { tokenizer: 'both', batchLimit: 100 })
  status = searchIndexStatus(dataDir); assert.equal(status.tokenizers.trigram.docCount, 12); assert.equal(status.tokenizers.unicode.docCount, 12); assert.equal(status.stale, false)
  withRead(dataDir, (db) => { assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '待删除的临时条目', limit: 20 }).hits.length, 0); assert.equal(searchDerived(db, { tokenizer: 'trigram', query: '稳定事实', limit: 20 }).hits.length, 12) })
})
