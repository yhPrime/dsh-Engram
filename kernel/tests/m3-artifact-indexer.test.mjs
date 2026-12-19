/** M3 artifact indexer acceptance tests: real temporary SQLite v4 stores only (os.tmpdir, synthetic facts). */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openM3Runtime } from '../persistence/m3-runtime.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { createArtifactIndexer, resolveScopedArtifactPath, classifyIndexedArtifact, artifactItemId, ARTIFACT_INDEXER_CODES, ARTIFACT_INDEXER_SCHEMA_VERSION, ARTIFACT_INDEXER_NAME } from '../continuity/artifact-indexer.js'

const T0 = '2026-12-19T04:00:00.000Z'
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
let clockTick = 0
const at = () => new Date(Date.parse(T0) + (++clockTick) * 1000).toISOString()
const BASE_VIEW = { goal: '完成 M3 交付物索引器', constraints: ['仅本地 SQLite'], plan: ['索引已验证交付物'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['运行索引'] }

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m3-indexer-'))
  const dataDir = path.join(root, 'data')
  const workspace = path.join(root, 'workspace')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(workspace, { recursive: true })
  let actor = null
  t.after(async () => { try { await actor?.close() } catch {} try { fs.rmSync(root, { recursive: true, force: true }) } catch {} })
  const db = openWriterConnection(primaryDbPath(dataDir))
  try { migrateDatabase(db, { appliedBy: 'm3-indexer-test', targetVersion: 2 }) } finally { db.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm3-indexer-gen', schemaVersion: 2 })
  actor = await openM3Runtime({ dataDir, actor: 'm3-indexer-test', actorId: 'm3:indexer-test' })
  const indexer = createArtifactIndexer({ runtime: actor, dataDir, clock: () => '2026-12-19T05:00:00.000Z' })
  return { root, dataDir, workspace, actor, indexer, scopeKey: normalizeWorkspaceKey(workspace) }
}
async function startThread(actor, workspace, threadId, sessionId, view = BASE_VIEW, applyBinding = true) {
  await actor.m2.startThread({ threadId, workspaceKey: workspace, title: '索引器集成 ' + threadId, userText: '继续当前工作', view, at: at() })
  if (applyBinding) await actor.m2.applyBinding({ sessionId, workspaceKey: workspace, currentUserFact: { explicitThreadId: threadId }, at: at() })
}
async function append(actor, threadId, kind, payload) {
  const r = await actor.m2.appendEvent({ threadId, kind, source: 'tool', authority: 'deterministic', payload, at: at() })
  return r.event ?? r
}
async function evidence(actor, threadId, input) {
  const r = await actor.m2.addEvidence({ threadId, kind: 'artifact', verification: 'verified', at: at(), ...input })
  return r.evidence ?? r
}
async function commitRevision(actor, threadId, view, evidenceRefIds, key) {
  const proposed = await actor.m2.proposeRevision(threadId, { view, origin: 'agent', authority: 'assistant', idempotencyKey: key, evidenceRefIds, at: at() })
  const committed = await actor.m2.commitRevision(proposed.candidate.candidateId, { at: at() })
  return committed.revision
}
async function linksOf(actor, scopeKey, filter = {}) {
  const r = await actor.m3.items.listLinks({ scopeKey, limit: 5000, ...filter })
  return r.items ?? r.links ?? r
}
async function getItem(actor, itemId) { const r = await actor.m3.items.get(itemId); return r?.item ?? r }

test('IDX-01 verified report + commit materialize with links; claimed/unsupported facts are reported, never promoted', async (t) => {
  const fx = await setup(t)
  const { actor, workspace, dataDir, indexer, scopeKey } = fx
  const thread = 'th_idx_a'
  await startThread(actor, workspace, thread, 'sess-idx-a')
  const reportPath = 'out/迁移锁超时复盘报告.md'
  const h1 = sha('report v1 synthetic bytes')
  const fullSha = '0123456789abcdef0123456789abcdef01234567'
  const writeEv = await append(actor, thread, 'file_write', { path: reportPath, sha256: h1, bytes: 4096, title: 'SQLite 迁移锁超时复盘报告', summary: '迁移锁超时后回滚并重试，已补齐回归验证。' })
  const verifyEv = await append(actor, thread, 'artifact_verified', { artifact: reportPath, artifactHash: h1, verified: true, actual: h1 })
  const evReport = await evidence(actor, thread, { evidenceId: 'ev_idx_report', sourceEventId: writeEv.eventId, verifiedByEventId: writeEv.eventId, locator: reportPath, contentHash: h1 })
  const evVerify = await evidence(actor, thread, { evidenceId: 'ev_idx_verify', sourceEventId: verifyEv.eventId, verifiedByEventId: verifyEv.eventId, locator: reportPath, contentHash: h1 })
  const commitEv = await append(actor, thread, 'commit', { commit: fullSha, subject: 'fix: 迁移锁超时回滚', repoLocator: workspace, files: [{ path: reportPath, sha256: h1 }, 'docs/other.md'] })
  const evCommit = await evidence(actor, thread, { evidenceId: 'ev_idx_commit', sourceEventId: commitEv.eventId, verifiedByEventId: commitEv.eventId, locator: 'commit:' + fullSha })
  const draftEv = await append(actor, thread, 'file_write', { path: 'out/草稿.md', sha256: sha('draft') })
  await evidence(actor, thread, { evidenceId: 'ev_idx_draft', sourceEventId: draftEv.eventId, verifiedByEventId: draftEv.eventId, locator: 'out/草稿.md', verification: 'claimed', contentHash: sha('draft') })
  const cmdEv = await append(actor, thread, 'command_result', { command: 'node --test', exitCode: 0, ok: true })
  await evidence(actor, thread, { evidenceId: 'ev_idx_cmd', sourceEventId: cmdEv.eventId, verifiedByEventId: cmdEv.eventId, locator: 'command:node-test' })
  const shortEv = await append(actor, thread, 'commit', { commit: 'abc1234', subject: 'short sha' })
  await evidence(actor, thread, { evidenceId: 'ev_idx_short', sourceEventId: shortEv.eventId, verifiedByEventId: shortEv.eventId, locator: 'commit:abc1234' })
  const noHashEv = await append(actor, thread, 'file_write', { path: 'out/nohash.txt' })
  await evidence(actor, thread, { evidenceId: 'ev_idx_nohash', sourceEventId: noHashEv.eventId, verifiedByEventId: noHashEv.eventId, locator: 'out/nohash.txt' })
  const escapeEv = await append(actor, thread, 'file_write', { path: '../outside.md', sha256: sha('outside') })
  await evidence(actor, thread, { evidenceId: 'ev_idx_escape', sourceEventId: escapeEv.eventId, verifiedByEventId: escapeEv.eventId, locator: '../outside.md', contentHash: sha('outside') })
  const revision = await commitRevision(actor, thread, { ...BASE_VIEW, goal: 'M3 交付物已物化' }, ['ev_idx_report', 'ev_idx_verify', 'ev_idx_commit'], 'idx-01-rev')
  const report = await indexer.indexThread(thread)
  assert.equal(report.schemaVersion, ARTIFACT_INDEXER_SCHEMA_VERSION)
  assert.equal(report.component, ARTIFACT_INDEXER_NAME)
  assert.equal(report.ok, true, JSON.stringify(report.failures)); assert.equal(report.status, 'ok')
  assert.equal(report.threadId, thread); assert.equal(report.scopeKey, scopeKey)
  assert.equal(report.revisionId, revision.revisionId); assert.equal(report.revisionNo, revision.revisionNo)
  assert.equal(report.failures.length, 0)
  assert.equal(report.counts.evidenceTotal, 8); assert.equal(report.counts.evidenceVerified, 7); assert.equal(report.counts.evidenceNotVerified, 1)
  assert.equal(report.counts.staleVerifiedEvidence, 0); assert.equal(report.counts.itemsCreated, 2); assert.equal(report.counts.itemsUpdated, 0); assert.equal(report.counts.linksCreated, 9)
  assert.equal(report.counts.evidenceUnsupported, 4); assert.equal(report.counts.failures, 0)
  const codes = report.unsupported.map((u) => u.code).sort()
  assert.deepEqual(codes, ['commit-sha-not-full', 'evidence-kind-not-file-artifact', 'evidence-not-verified', 'file-content-hash-unavailable', 'path-escapes-scope'])
  const docReport = report.items.find((i) => i.itemKind === 'report'); assert.ok(docReport)
  assert.equal(docReport.action, 'created'); assert.equal(docReport.locatorPath, reportPath); assert.equal(docReport.contentHash, h1)
  const item = await getItem(actor, docReport.itemId)
  assert.equal(item.itemId, docReport.itemId); assert.equal(item.itemKind, 'report'); assert.equal(item.verification, 'verified'); assert.equal(item.status, 'active')
  assert.equal(item.scopeKey, scopeKey); assert.equal(item.locatorPath, reportPath); assert.equal(item.contentHash, h1); assert.equal(item.hashAlgo, 'sha256'); assert.equal(item.sizeBytes, 4096)
  assert.equal(item.title, 'SQLite 迁移锁超时复盘报告'); assert.equal(item.summary, '迁移锁超时后回滚并重试，已补齐回归验证。')
  assert.equal(item.originThreadId, thread); assert.ok(['ev_idx_report', 'ev_idx_verify'].includes(item.originEvidenceId)); assert.equal(item.originRevisionId, revision.revisionId); assert.equal(item.sessionId, 'sess-idx-a')
  assert.equal(item.provenance.proof, 'deterministicEvidenceProblem'); assert.equal(item.provenance.sessionIdSource, 'latest-thread-binding')
  const docLinks = await linksOf(actor, scopeKey, { fromId: docReport.itemId }); const docPred = docLinks.map((l) => l.predicate).sort()
  assert.deepEqual(docPred, ['committed_as', 'present_in', 'produced_by', 'verified_by', 'verified_by'])
  const byPred = (p, id = docReport.itemId) => docLinks.filter((l) => l.predicate === p && l.from_id === id)
  assert.equal(byPred('produced_by')[0].to_id, thread); assert.equal(byPred('produced_by')[0].to_kind, 'work_thread')
  assert.equal(byPred('present_in')[0].to_id, revision.revisionId)
  assert.deepEqual(byPred('verified_by').map((l) => l.to_id).sort(), ['ev_idx_report', 'ev_idx_verify'])
  const commitReport = report.items.find((i) => i.itemKind === 'commit'); assert.ok(commitReport); assert.equal(commitReport.commitSha, fullSha)
  const commitItem = await getItem(actor, commitReport.itemId)
  assert.equal(commitItem.commitSha, fullSha); assert.equal(commitItem.verification, 'verified'); assert.equal(commitItem.repoLocator, workspace); assert.ok(commitItem.title.startsWith('提交 ' + fullSha.slice(0, 12))); assert.equal(commitItem.summary, 'fix: 迁移锁超时回滚'); assert.equal(commitItem.originRevisionId, revision.revisionId)
  const commitLinks = await linksOf(actor, scopeKey, { fromId: commitReport.itemId }); const cpred = commitLinks.map((l) => l.predicate).sort()
  assert.deepEqual(cpred, ['includes', 'present_in', 'recorded_in', 'verified_by'])
  assert.equal(commitLinks.find((l) => l.predicate === 'includes').to_id, docReport.itemId)
  assert.equal(commitLinks.find((l) => l.predicate === 'recorded_in').to_id, thread)
  assert.equal(commitLinks.find((l) => l.predicate === 'verified_by').to_id, 'ev_idx_commit')
  const stored = await actor.m3.items.listByScope({ scopeKey, limit: 100 }); assert.equal(stored.items.length, 2)
  assert.equal(stored.items.some((i) => i.verification !== 'verified' || i.status !== 'active'), false)
})

test('IDX-02 re-index is idempotent; a newer verified hash makes one new version and old evidence never overwrites it', async (t) => {
  const fx = await setup(t)
  const { actor, workspace, indexer, scopeKey } = fx
  const thread = 'th_idx_versions'
  await startThread(actor, workspace, thread, 'sess-idx-v')
  const reportPath = 'docs/iteration-report.md'
  const h1 = sha('iteration one'); const h2 = sha('iteration two')
  const e1 = await append(actor, thread, 'file_write', { path: reportPath, sha256: h1, bytes: 11 })
  await evidence(actor, thread, { evidenceId: 'ev_idx_v1', sourceEventId: e1.eventId, verifiedByEventId: e1.eventId, locator: reportPath, contentHash: h1 })
  const r1 = await commitRevision(actor, thread, { ...BASE_VIEW, goal: '第一轮报告' }, ['ev_idx_v1'], 'idx-02-rev1')
  const first = await indexer.indexThread(thread)
  assert.equal(first.ok, true, JSON.stringify(first.failures)); assert.equal(first.counts.itemsCreated, 1); assert.equal(first.counts.linksCreated, 3)
  const itemId = first.items[0].itemId
  const again = await indexer.indexThread(thread)
  assert.equal(again.ok, true); assert.equal(again.counts.itemsCreated, 0); assert.equal(again.counts.itemsUpdated, 0); assert.equal(again.counts.itemsUnchanged, 1); assert.equal(again.counts.linksCreated, 0); assert.ok(again.counts.linksUnchanged > 0)
  const e2 = await append(actor, thread, 'file_write', { path: reportPath, sha256: h2, bytes: 12 })
  await evidence(actor, thread, { evidenceId: 'ev_idx_v2', sourceEventId: e2.eventId, verifiedByEventId: e2.eventId, locator: reportPath, contentHash: h2 })
  const r2 = await commitRevision(actor, thread, { ...BASE_VIEW, goal: '第二轮报告已修正' }, ['ev_idx_v2'], 'idx-02-rev2')
  const second = await indexer.indexThread(thread)
  assert.equal(second.ok, true)
  assert.equal(second.counts.evidenceTotal, 2); assert.equal(second.counts.staleVerifiedEvidence, 1); assert.equal(second.counts.evidenceUnsupported, 0)
  assert.equal(second.counts.itemsUpdated, 1); assert.equal(second.counts.itemsCreated, 0)
  const upd = second.items.find((i) => i.itemId === itemId); assert.equal(upd.action, 'updated'); assert.equal(upd.contentHash, h2); assert.equal(upd.version, 2)
  const item = await getItem(actor, itemId); assert.equal(item.contentHash, h2); assert.equal(item.sizeBytes, 12); assert.equal(item.originEvidenceId, 'ev_idx_v2'); assert.equal(item.originRevisionId, r2.revisionId)
  const versions = await actor.m3.items.listVersions(itemId); assert.equal(versions.length, 2); assert.equal(versions[0].content_hash, h1); assert.equal(versions[1].content_hash, h2)
  const links = await linksOf(actor, scopeKey, { fromId: itemId })
  const present = links.filter((l) => l.predicate === 'present_in').map((l) => l.to_id).sort(); assert.deepEqual(present, [r1.revisionId, r2.revisionId].sort())
  assert.ok(links.some((l) => l.predicate === 'verified_by' && l.to_id === 'ev_idx_v2'))
  assert.ok(!links.some((l) => l.predicate === 'verified_by' && l.to_id === 'ev_idx_v1' && l.provenance?.contentHash === h2), 'old evidence must not be relabelled as proving the new hash')
  const third = await indexer.indexThread(thread); assert.equal(third.ok, true); assert.equal(third.counts.itemsUpdated, 0); assert.equal(third.counts.itemsUnchanged, 1); assert.equal(third.counts.linksCreated, 0)
})

test('IDX-03 backfill is bounded, workspace-filtered, resumable from failure cursor and idempotent on replay', async (t) => {
  const fx = await setup(t)
  const { actor, workspace, dataDir, indexer, scopeKey, root } = fx
  async function seedOne(threadId, ws, name) {
    await startThread(actor, ws, threadId, 'sess-' + threadId)
    const h = sha('backfill ' + threadId)
    const ev = await append(actor, threadId, 'file_write', { path: 'reports/' + name + '.md', sha256: h })
    await evidence(actor, threadId, { evidenceId: 'ev_' + threadId, sourceEventId: ev.eventId, verifiedByEventId: ev.eventId, locator: 'reports/' + name + '.md', contentHash: h })
  }
  await seedOne('th_bf_a', workspace, 'a')
  await seedOne('th_bf_b', workspace, 'b')
  const otherWs = path.join(root, 'other-workspace'); fs.mkdirSync(otherWs, { recursive: true })
  await seedOne('th_bf_other', otherWs, 'other')
  const failingRuntime = { m3: { items: { upsert: async () => { throw new Error('synthetic upsert outage') }, addLink: actor.m3.items.addLink } } }
  const failing = createArtifactIndexer({ runtime: failingRuntime, dataDir, clock: () => '2026-12-19T05:01:00.000Z' })
  const stopped = await failing.backfill({ limit: 5, workspaceKey: workspace })
  assert.equal(stopped.ok, false); assert.equal(stopped.status, 'partial'); assert.equal(stopped.done, false)
  assert.equal(stopped.totalThreads, 2); assert.equal(stopped.startOffset, 0); assert.equal(stopped.nextOffset, 0); assert.deepEqual(stopped.nextCursor, { offset: 0 })
  assert.equal(stopped.counts.threadsScanned, 1); assert.equal(stopped.counts.threadsSucceeded, 0); assert.equal(stopped.counts.threadsFailed, 1); assert.equal(stopped.counts.failures, 1); assert.equal(stopped.failures.length, 1)
  assert.equal(stopped.results.length, 1); assert.equal(stopped.results[0].ok, false); assert.equal(stopped.failures[0].threadId, stopped.results[0].threadId)
  const resumed = await indexer.backfill({ limit: 5, workspaceKey: workspace, cursor: stopped.nextCursor })
  assert.equal(resumed.ok, true, JSON.stringify(resumed.failures)); assert.equal(resumed.status, 'ok'); assert.equal(resumed.done, true); assert.equal(resumed.startOffset, 0); assert.equal(resumed.nextOffset, 2); assert.deepEqual(resumed.nextCursor, { offset: 2 })
  assert.equal(resumed.totalThreads, 2); assert.equal(resumed.counts.threadsScanned, 2); assert.equal(resumed.counts.threadsSucceeded, 2); assert.equal(resumed.counts.threadsFailed, 0); assert.equal(resumed.counts.itemsCreated, 2); assert.equal(resumed.counts.failures, 0); assert.equal(resumed.failures.length, 0)
  assert.deepEqual(resumed.results.map((r) => r.threadId).sort(), ['th_bf_a', 'th_bf_b'])
  const firstPage = await indexer.backfill({ limit: 1 })
  assert.equal(firstPage.totalThreads, 3); assert.equal(firstPage.done, false); assert.equal(firstPage.nextOffset, 1); assert.equal(firstPage.results.length, 1); assert.equal(firstPage.ok, true)
  assert.equal(firstPage.counts.itemsUnchanged, 1); assert.equal(firstPage.counts.itemsCreated, 0)
  const secondPage = await indexer.backfill({ limit: 1, cursor: firstPage.nextCursor })
  assert.equal(secondPage.startOffset, 1); assert.equal(secondPage.done, false); assert.equal(secondPage.nextOffset, 2); assert.equal(secondPage.results.length, 1); assert.equal(secondPage.ok, true)
  const otherPage = await indexer.backfill({ limit: 10, cursor: { offset: 2 } })
  assert.equal(otherPage.startOffset, 2); assert.equal(otherPage.nextOffset, 3); assert.equal(otherPage.done, true); assert.equal(otherPage.ok, true); assert.equal(otherPage.results.length, 1); assert.equal(otherPage.results[0].ok, true); assert.equal(otherPage.results[0].items[0].itemKind, 'report')
  const wsItems = await actor.m3.items.listByScope({ scopeKey, limit: 100 }); assert.equal(wsItems.items.length, 2)
  const otherItems = await actor.m3.items.listByScope({ scopeKey: normalizeWorkspaceKey(otherWs), limit: 100 }); assert.equal(otherItems.items.length, 1); assert.equal(otherItems.items[0].originThreadId, 'th_bf_other')
})

test('IDX-04 lexical scope/path helpers and fail-closed configuration errors', async (t) => {
  const fx = await setup(t)
  const { workspace, dataDir, actor, indexer, scopeKey } = fx
  const inside = resolveScopedArtifactPath(workspace, 'out\\报告.md')
  assert.equal(inside.ok, true); assert.equal(inside.relativePath, 'out/报告.md'); assert.equal(inside.windows, true)
  assert.equal(resolveScopedArtifactPath(workspace, '../escape.md').ok, false); assert.equal(resolveScopedArtifactPath(workspace, '../escape.md').reason, 'path-escapes-scope')
  assert.equal(resolveScopedArtifactPath(workspace, 'out/../../escape.md').reason, 'path-escapes-scope')
  assert.equal(resolveScopedArtifactPath(workspace, 'https://example.invalid/a.md').reason, 'locator-not-file-path')
  assert.equal(resolveScopedArtifactPath(workspace, '~/secret.md').reason, 'locator-not-file-path')
  assert.equal(resolveScopedArtifactPath(workspace, '').reason, 'locator-not-file-path')
  assert.equal(resolveScopedArtifactPath('workspace:opaque', 'out/a.md').reason, 'scope-not-filesystem')
  const posix = resolveScopedArtifactPath('/srv/work/app', 'docs/a.md'); assert.equal(posix.ok, true); assert.equal(posix.relativePath, 'docs/a.md'); assert.equal(posix.windows, false); assert.equal(resolveScopedArtifactPath('/srv/work/app', '/srv/other/a.md').reason, 'path-escapes-scope')
  assert.deepEqual(classifyIndexedArtifact('out/报告.md', {}), { itemKind: 'report', title: '报告', ext: '.md' })
  assert.equal(classifyIndexedArtifact('notes/readme.txt', {}).itemKind, 'document')
  assert.equal(classifyIndexedArtifact('notes/readme.txt', { artifactKind: 'report', title: ' 标题 ' }).itemKind, 'report')
  assert.equal(classifyIndexedArtifact('notes/readme.txt', { title: ' 标题 ' }).title, '标题')
  const idA = artifactItemId({ itemKind: 'report', scopeKey, threadId: 't1', locatorPath: 'out/a.md' })
  assert.equal(idA, artifactItemId({ itemKind: 'report', scopeKey, threadId: 't1', locatorPath: 'out/a.md' }))
  assert.notEqual(idA, artifactItemId({ itemKind: 'report', scopeKey, threadId: 't2', locatorPath: 'out/a.md' }))
  assert.notEqual(idA, artifactItemId({ itemKind: 'document', scopeKey, threadId: 't1', locatorPath: 'out/a.md' }))
  assert.notEqual(artifactItemId({ itemKind: 'commit', scopeKey, threadId: 't1', commitSha: 'a'.repeat(40) }), artifactItemId({ itemKind: 'commit', scopeKey, threadId: 't1', commitSha: 'b'.repeat(40) }))
  assert.throws(() => createArtifactIndexer({ dataDir }), (e) => e.code === ARTIFACT_INDEXER_CODES.CONFIG)
  assert.throws(() => createArtifactIndexer({ runtime: actor }), (e) => e.code === ARTIFACT_INDEXER_CODES.CONFIG)
  assert.throws(() => createArtifactIndexer({}), (e) => e.code === ARTIFACT_INDEXER_CODES.CONFIG)
  await assert.rejects(() => indexer.indexThread(''), (e) => e.code === ARTIFACT_INDEXER_CODES.CONFIG)
  await assert.rejects(() => indexer.indexThread('th_does_not_exist'), (e) => e.code === ARTIFACT_INDEXER_CODES.THREAD_NOT_FOUND)
  await assert.rejects(() => indexer.backfill({ limit: 0 }), (e) => e.code === ARTIFACT_INDEXER_CODES.CONFIG)
  await assert.rejects(() => indexer.backfill({ limit: 1001 }), (e) => e.code === ARTIFACT_INDEXER_CODES.CONFIG)
  await assert.rejects(() => indexer.backfill({ cursor: { offset: -1 } }), (e) => e.code === ARTIFACT_INDEXER_CODES.INVALID_CURSOR)
  await assert.rejects(() => indexer.backfill({ cursor: '0' }), (e) => e.code === ARTIFACT_INDEXER_CODES.INVALID_CURSOR)
  assert.equal((await indexer.backfill({ limit: 5 })).done, true)
})
