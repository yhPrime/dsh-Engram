import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  openEngramRuntime, openWriterConnection, openReadOnly, writeStoreStateAtomic,
  createBackup, verifyBackup, primaryDbPath, detectActiveWriter, migrateDatabase,
} from '../persistence/index.js'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { createHardEraseService, HARD_ERASE_CODES, HARD_ERASE_LIMITS } from '../m4/hard-erase-service.js'

const roots = []
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } })
const FIXED_POLICY = { version: 'm4-hard-erase-fixture-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }
function nominateArgs(callId, text, kind, scopeKind, scopeKey) {
  const args = { kind, text, reason: 'm4 hard erase sqlite fixture' }
  return { version: 1, sourceToolCallId: callId, rawArgs: args, rawArgsHash: sha256Hex(canonicalJson(args)), sessionId: 'sess-m4erase', turnId: 'turn-m4erase', workspaceKey: 'workspace:w', mode: 'on', actorKind: 'model', actorId: 'model:' + callId, policy: FIXED_POLICY, validation: { decision: 'auto_pin', normalized: { kind, text, reason: args.reason, scope: { kind: scopeKind, key: scopeKey }, sourceRefs: ['user:sql'] } } }
}
const shaFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
async function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4erase-')); roots.push(base); const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true })
  const seed = openWriterConnection(primaryDbPath(data)); migrateDatabase(seed, { appliedBy: 'm4-hard-erase-test', targetVersion: 5 }); seed.close(); writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-hard-erase', schemaVersion: 5 })
  let actor = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:fixture', processEpoch: 'mep_erase_test' })
  const put = async (callId, text, kind = 'fact', scopeKind = 'workspace', scopeKey = 'workspace:w') => { const r = await actor.m4.candidates.nominate(nominateArgs(callId, text, kind, scopeKind, scopeKey)); assert.equal(typeof r.memoryId, 'string', JSON.stringify(r)); return r }
  return { base, data, actor, put }
}
function writer(data) { return openWriterConnection(primaryDbPath(data)) }
function insertAuditFixture(db, { action, memoryId, at }) { const row = { auditId: 'm4a_fixture_' + crypto.randomUUID(), ts: at || new Date().toISOString(), actorKind: 'user', actorId: 'user:alice', action, targetKind: 'm4_memory', targetId: memoryId ?? null, versionId: null, requestId: 'fixture_req_' + crypto.randomUUID(), detail: { marker: 'keep-unrelated-audit' } }; const detailJson = canonicalJson(row.detail); const hash = sha256Hex(canonicalJson({ auditId: row.auditId, ts: row.ts, actorKind: row.actorKind, actorId: row.actorId, action: row.action, targetKind: row.targetKind, targetId: row.targetId, versionId: row.versionId, requestId: row.requestId, detail: row.detail })); db.prepare('INSERT INTO m4_audit_events(audit_id,ts,actor_kind,actor_id,action,target_kind,target_id,version_id,request_id,detail_json,record_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(row.auditId, row.ts, row.actorKind, row.actorId, row.action, row.targetKind, row.targetId, row.versionId, row.requestId, detailJson, hash); return { ...row, recordHash: hash } }
const verifier = (calls) => async (challenge) => { calls.push(challenge); return true }
const USER_ERASE = { actorKind: 'user', confirmation: true }
function verifyAllAudits(db) { for (const r of db.prepare('SELECT * FROM m4_audit_events').all()) { const detail = JSON.parse(r.detail_json); const hash = sha256Hex(canonicalJson({ auditId: r.audit_id, ts: r.ts, actorKind: r.actor_kind, actorId: r.actor_id, action: r.action, targetKind: r.target_kind, targetId: r.target_id ?? null, versionId: r.version_id ?? null, requestId: r.request_id ?? null, detail })); assert.equal(hash, r.record_hash, 'audit record hash intact for ' + r.audit_id) } }

test('M4-HARD-ERASE-01 explicit user-only erase: binding, scope rejection, derived/FTS/candidate wipe, survivors/audits intact, active DB and WAL/SHM free of target text, restart + idempotent replay', async () => {
  const { data, actor, put } = await fixture(); let a2 = null
  const TARGET = 'SECRET-HARD-ERASE-TARGET 绝不残留的普通事实正文。'
  const OTHER = 'KEEP-UNRELATED-FACT 其他普通事实必须完好。'
  const RULE = 'KEEP-UNRELATED-RULE 每条结果先给真实检查。'
  const PINNED = 'KEEP-UNRELATED-PIN 用户偏好的输出格式保持完好。'
  try {
    const targetNom = await put('erase-call-target', TARGET); const target = { memoryId: targetNom.memoryId, versionId: targetNom.versionId, hash: targetNom.hash }; const targetRead = await actor.m4.read.getMemory(target.memoryId); target.versionId = targetRead.currentVersionId; target.hash = targetRead.contentHash
    const other = await put('erase-call-other', OTHER)
    const pinned = await put('erase-call-pinned', PINNED, 'preference')
    const rule = await actor.m4.rule.createPending({ originalText: RULE, scope: { kind: 'workspace', key: 'workspace:w' }, origin: 'user_manual', authority: 'user', createdBy: 'user:alice' })
    await actor.close(); a2 = null
    let db = writer(data)
    const at = new Date().toISOString()
    const keptAuditA = insertAuditFixture(db, { action: 'fixture.keep.one', memoryId: other.memoryId, at })
    const keptAuditB = insertAuditFixture(db, { action: 'fixture.keep.two', memoryId: rule.ruleId, at })
    db.prepare('INSERT INTO m4_derived_state(memory_id,temperature,visibility,computed_at,reason,details_json) VALUES(?,?,?,?,?,?)').run(target.memoryId, 'warm', 'visible', at, 'fixture', JSON.stringify({ heatScore: 0.4, note: TARGET }))
    db.prepare("INSERT INTO search_fts_trigram(doc_kind,doc_id,title,body) VALUES('m4_memory',?,?,?)").run(target.memoryId, TARGET, TARGET)
    db.prepare("INSERT INTO search_fts_trigram(doc_kind,doc_id,title,body) VALUES('m4_memory',?,?,?)").run(other.memoryId, OTHER, OTHER)
    db.prepare("INSERT INTO search_fts_unicode(doc_kind,doc_id,title,body) VALUES('m4_memory',?,?,?)").run(target.memoryId, TARGET, TARGET)
    db.close()
    assert.equal(detectActiveWriter(data).active, false)
    const calls = []; const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: verifier(calls) })
    await assert.rejects(() => svc.request({ ...USER_ERASE, memoryId: target.memoryId, userId: 'model:bad', actorKind: 'model' }), (e) => e.code === HARD_ERASE_CODES.UNAUTHORIZED)
    const unverified = createHardEraseService({ dataDir: data }); await assert.rejects(() => unverified.request({ actorKind: 'user', userId: 'user:alice', memoryId: target.memoryId }), (e) => e.code === HARD_ERASE_CODES.UNAUTHORIZED)
    await assert.rejects(() => svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: target.memoryId, expectedVersionId: 'stale_version_id' }), (e) => e.code === HARD_ERASE_CODES.VERSION_CONFLICT)
    const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: target.memoryId, expectedVersionId: target.versionId, expectedContentHash: target.hash, backupPolicy: 'preserve-and-report' })
    assert.equal(req.status, 'requested'); assert.equal(req.requiresPinRelease, false); assert.equal(req.scopeHash.length, 64); assert.equal(req.requestedBy, 'user:alice')
    const reqFile = path.join(data, '.erase', 'requests', req.eraseId + '.json'); assert.equal(fs.readFileSync(reqFile, 'utf8').includes(TARGET), false, 'request journal must not copy target text')
    const pv = await svc.preview({ eraseId: req.eraseId }); assert.equal(pv.bindingCurrent, true); assert.equal(pv.requiresPinRelease, false)
    await assert.rejects(() => svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:bob', scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.UNAUTHORIZED)
    await assert.rejects(() => svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: '0'.repeat(64) }), (e) => e.code === HARD_ERASE_CODES.SCOPE_MISMATCH)
    await assert.rejects(() => svc.confirm({ actorKind: 'user', userId: 'user:alice', eraseId: req.eraseId, scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.CONFIRMATION_REQUIRED)
    await assert.rejects(() => svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.CONFIRMATION_REQUIRED)
    await assert.rejects(() => svc.execute({ actorKind: 'model', userId: 'user:alice', eraseId: req.eraseId, confirmation: true, scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.UNAUTHORIZED)
    const conf = await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash, versionId: req.versionId, contentHash: req.contentHash })
    assert.equal(conf.status, 'confirmed'); assert.ok(conf.confirmedAt); assert.ok(calls.some((c) => c.action === 'confirm' && c.scopeHash === req.scopeHash)); assert.equal(calls.some((c) => c.action === 'release-pin'), false, 'ordinary target must not release unrelated pins')
    // Active writer must prevent execute: started actor holds the single-writer lock.
    const live = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:live', processEpoch: 'mep_erase_live' })
    try { await assert.rejects(() => svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }), (e) => e.code === 'STORE_WRITER_LOCKED'); assert.ok(await live.m4.read.getMemory(target.memoryId), 'target still present after refused live execute') } finally { await live.close() }
    const oldMainShaBefore = shaFile(primaryDbPath(data))
    const result = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash, versionId: req.versionId, versionNo: req.versionNo, contentHash: req.contentHash })
    assert.equal(result.ok, true); assert.equal(result.idempotent, false); assert.equal(result.status, 'scrubbed-active-store'); assert.equal(result.eraseId, req.eraseId); assert.equal(result.integrity, 'ok'); assert.equal(result.foreignKeys, 'ok'); assert.equal(result.schemaVersion, 5); assert.equal(result.mediaLevelSanitisation, false); assert.equal(result.externalCopies, 'untouched'); assert.equal(result.scope, HARD_ERASE_LIMITS.scope)
    const mainPath = primaryDbPath(data); assert.equal(fs.existsSync(mainPath + '-wal'), false, 'old WAL must be scrubbed/removed'); assert.equal(fs.existsSync(mainPath + '-shm'), false, 'old SHM must be scrubbed/removed'); assert.equal(result.oldDbSha256, oldMainShaBefore); assert.equal(result.newDbSha256, shaFile(mainPath)); assert.notEqual(result.oldDbSha256, result.newDbSha256)
    const activeBytes = fs.readFileSync(mainPath); assert.equal(activeBytes.includes(Buffer.from(TARGET, 'utf8')), false, 'active rebuilt DB must not contain target text bytes'); assert.equal(activeBytes.includes(Buffer.from(RULE, 'utf8')), true, 'surviving rule text must be present'); assert.equal(activeBytes.includes(Buffer.from(OTHER, 'utf8')), true); assert.equal(activeBytes.includes(Buffer.from(PINNED, 'utf8')), true)
    const certFile = path.join(data, '.erase', 'certificates', req.eraseId + '.json'); assert.equal(fs.existsSync(certFile), true); const certText = fs.readFileSync(certFile, 'utf8'); assert.equal(certText.includes(TARGET), false, 'certificate must not copy raw text'); assert.equal(fs.existsSync(path.join(data, '.erase', 'journal.json')), false, 'journal is finalized'); assert.equal(fs.existsSync(path.join(data, '.erase', 'work', req.eraseId)), false, 'staging removed')
    const check = openReadOnly(mainPath)
    try {
      assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.equal(check.prepare('PRAGMA foreign_key_check').all().length, 0)
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(target.memoryId).n, 0); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_memory_versions WHERE memory_id=?').get(target.memoryId).n, 0); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_derived_state WHERE memory_id=?').get(target.memoryId).n, 0); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_candidates WHERE memory_id=?').get(target.memoryId).n, 0); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_lifecycle_events WHERE memory_id=?').get(target.memoryId).n, 0)
      assert.ok(check.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(other.memoryId)); assert.ok(check.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(pinned.memoryId)); assert.ok(check.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(rule.ruleId)); assert.equal(check.prepare('SELECT active FROM m4_pins WHERE memory_id=?').get(pinned.memoryId).active, 1, 'unrelated pin remains active'); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_rule_versions WHERE rule_id=?').get(rule.ruleId).n, 1)
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM search_fts_trigram WHERE search_fts_trigram MATCH ?').get('"SECRET"').n, 0); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM search_fts_trigram').get().n, 1); assert.equal(check.prepare('SELECT doc_id FROM search_fts_trigram').get().doc_id, other.memoryId); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM search_fts_unicode').get().n, 0)
      assert.ok(check.prepare('SELECT 1 AS p FROM m4_audit_events WHERE audit_id=? AND record_hash=?').get(keptAuditA.auditId, keptAuditA.recordHash)); assert.ok(check.prepare('SELECT 1 AS p FROM m4_audit_events WHERE audit_id=? AND record_hash=?').get(keptAuditB.auditId, keptAuditB.recordHash)); assert.equal(check.prepare('SELECT COUNT(*) AS n FROM m4_audit_events WHERE target_id=?').get(target.memoryId).n, 0)
      verifyAllAudits(check); const tomb = check.prepare("SELECT * FROM m4_audit_events WHERE action='memory.hard_erase'").all(); assert.equal(tomb.length, 1); assert.equal(tomb[0].target_kind, 'm4_erase_tombstone'); assert.equal(tomb[0].detail_json.includes(TARGET), false); assert.equal(tomb[0].audit_id, result.auditId)
      assert.equal(check.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
    } finally { check.close() }
    const replay = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(replay.ok, true); assert.equal(replay.idempotent, true); assert.equal(replay.newDbSha256, result.newDbSha256); assert.equal(shaFile(mainPath), result.newDbSha256, 'idempotent replay must not rewrite DB'); assert.equal(replay.certificateSha256, result.certificateSha256)
    const st = await svc.status({ eraseId: req.eraseId }); assert.equal(st.request.status, 'scrubbed'); assert.ok(st.certificate)
    const actor2 = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:after', processEpoch: 'mep_erase_after' }); a2 = actor2
    assert.equal(await actor2.m4.read.getMemory(target.memoryId), null, 'erased memory must not be readable after restart'); assert.ok(await actor2.m4.read.getMemory(other.memoryId)); assert.equal((await actor2.m4.read.listPins({ active: true })).length, 1); assert.equal((await actor2.m4.read.listPins({ active: true }))[0].memoryId, pinned.memoryId); assert.ok(await actor2.m4.read.getRule(rule.ruleId)); assert.equal((await actor2.m4.read.listAudit({ action: 'memory.hard_erase' })).length, 1)
  } finally { try { await actor.close() } catch {} try { if (a2) await a2.close() } catch {} }
})


test('M4-HARD-ERASE-02 pinned target requires explicit user pin release before confirm/execute; pins are not auto-released; unpinned survivors stay intact', async () => {
  const { data, actor, put } = await fixture(); let actorAfter = null
  const TARGET = 'PINNED-SECRET-HARD-ERASE 用户偏好必须显式解除保护后才可擦。'
  const OTHER = 'KEEP-OTHER-PINNED 另一条受保护偏好保持完好。'
  try {
    const tn = await put('erase-pinned-target', TARGET, 'preference'); const readT = await actor.m4.read.getMemory(tn.memoryId); const target = { memoryId: tn.memoryId, versionId: readT.currentVersionId, contentHash: readT.contentHash }
    const on = await put('erase-other-pinned', OTHER, 'preference')
    await actor.close()
    const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: async () => true })
    const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: target.memoryId, expectedVersionId: target.versionId, expectedContentHash: target.contentHash, backupPolicy: 'preserve-and-report', reason: 'explicit user asks erase pinned preference' })
    assert.equal(req.pinned, true); assert.equal(req.requiresPinRelease, true); assert.equal(req.pinIds.length, 1)
    await assert.rejects(() => svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.PIN_RELEASE_REQUIRED)
    await assert.rejects(() => svc.releasePin({ actorKind: 'user', userId: 'user:alice', eraseId: req.eraseId, scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.CONFIRMATION_REQUIRED)
    await assert.rejects(() => svc.releasePin({ actorKind: 'model', userId: 'user:alice', eraseId: req.eraseId, scopeHash: req.scopeHash, confirmation: true }), (e) => e.code === HARD_ERASE_CODES.UNAUTHORIZED)
    await assert.rejects(() => svc.releasePin({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:bob', scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.UNAUTHORIZED)
    let db0 = openReadOnly(primaryDbPath(data)); try { assert.equal(db0.prepare('SELECT active FROM m4_pins WHERE memory_id=?').get(target.memoryId).active, 1, 'refused release must not unpin') } finally { db0.close() }
    const rel = await svc.releasePin({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(rel.ok, true); assert.equal(rel.status, 'pin_released'); assert.equal(rel.releasedPinIds.length, 1); assert.equal(rel.idempotent, false); assert.match(rel.note, /explicit user/i)
    const relReplay = await svc.releasePin({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(relReplay.idempotent, true)
    let db1 = openReadOnly(primaryDbPath(data)); try { const row = db1.prepare('SELECT active,released_by,release_via,released_at FROM m4_pins WHERE memory_id=?').get(target.memoryId); assert.equal(row.active, 0); assert.equal(row.released_by, 'user:alice'); assert.equal(row.release_via, 'hard-erase'); assert.ok(row.released_at); assert.equal(db1.prepare('SELECT active FROM m4_pins WHERE memory_id=?').get(on.memoryId).active, 1, 'release is scoped to erase target only'); assert.equal(db1.prepare("SELECT COUNT(*) AS n FROM m4_audit_events WHERE action='erase.pin_released' AND target_id=?").get(req.eraseId).n, 1); verifyAllAudits(db1) } finally { db1.close() }
    const conf = await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(conf.status, 'confirmed')
    const res = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(res.status, 'scrubbed-active-store'); assert.equal(fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(TARGET)), false); assert.equal(fs.existsSync(primaryDbPath(data) + '-wal'), false); assert.equal(fs.existsSync(primaryDbPath(data) + '-shm'), false)
    const a = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:pinned-after', processEpoch: 'mep_erase_pinned' }); actorAfter = a
    assert.equal(await a.m4.read.getMemory(target.memoryId), null); assert.ok(await a.m4.read.getMemory(on.memoryId)); assert.equal((await a.m4.read.listPins({ active: true })).length, 1); assert.equal((await a.m4.read.listPins({ active: true }))[0].memoryId, on.memoryId); assert.equal((await a.m4.read.listAudit({ action: 'erase.pin_released' })).length, 1)
  } finally { try { await actor.close() } catch {} try { if (actorAfter) await actorAfter.close() } catch {} }
})

test('M4-HARD-ERASE-03 concurrent version change after confirmation is rejected: no install/erase occurs and the newer version is untouched', async () => {
  const { data, actor, put } = await fixture(); let actorAfter = null
  const TARGET = 'STALE-BINDING-ORIGINAL 确认后原版本被并发替代不可擦。'; const NEWTEXT = 'STALE-BINDING-NEWER 并发发生的新版本必须保留。'; const OTHER = 'KEEP-STALE-OTHER 无关事实。'
  try {
    const tn = await put('erase-stale-target', TARGET); const other = await put('erase-stale-other', OTHER); const rt = await actor.m4.read.getMemory(tn.memoryId); await actor.close()
    const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: async () => true })
    const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: tn.memoryId, expectedVersionId: rt.currentVersionId, expectedVersionNo: rt.current_version_no, expectedContentHash: rt.contentHash }); await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash })
    let w = writer(data); const now = new Date().toISOString(); const newVer = 'm4v_stale_' + crypto.randomUUID(); w.prepare('INSERT INTO m4_memory_versions(version_id,memory_id,revision,text,content_hash,normalized_text_hash,authority,origin,created_by,created_via,source_refs_json,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(newVer, tn.memoryId, 2, NEWTEXT, sha256Hex(NEWTEXT), sha256Hex(NEWTEXT), 'user', 'user_manual', 'user:alice', 'fixture-concurrent-update', '[]', '{}', now); w.prepare('UPDATE m4_memories SET current_version_no=2,updated_at=? WHERE memory_id=?').run(now, tn.memoryId); w.close()
    const beforeSha = shaFile(primaryDbPath(data)); const beforeBytes = fs.readFileSync(primaryDbPath(data))
    await assert.rejects(() => svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }), (e) => e.code === HARD_ERASE_CODES.VERSION_CONFLICT)
    assert.equal(shaFile(primaryDbPath(data)), beforeSha, 'stale execute must not swap generations'); assert.ok(beforeBytes.includes(Buffer.from(NEWTEXT))); assert.equal(fs.existsSync(path.join(data, '.erase', 'certificates', req.eraseId + '.json')), false); assert.equal((await svc.status({ eraseId: req.eraseId })).request.status, 'confirmed')
    const a = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:stale-after', processEpoch: 'mep_erase_stale' }); actorAfter = a
    const m = await a.m4.read.getMemory(tn.memoryId); assert.equal(m.text, NEWTEXT); assert.equal(m.currentVersionId, newVer); assert.ok(await a.m4.read.getMemory(other.memoryId))
  } finally { try { await actor.close() } catch {} try { if (actorAfter) await actorAfter.close() } catch {} }
})

test('M4-HARD-ERASE-04 backup boundaries: preserve-and-report leaves verified snapshot intact and reports residual; erase-verified-local deletes only verified local snapshot containing target and never claims media-level sanitisation', async () => {
  const { data, actor, put } = await fixture(); let a2 = null
  const T1 = 'BACKUP-RESIDUAL-TARGET-ONE 默认保留备份但明示残留。'; const T2 = 'BACKUP-LOCAL-TARGET-TWO 明确选择清除已验证本地备份。'; const KEEP = 'KEEP-BACKUP-SURVIVOR 不相关事实不动。'
  try {
    const t1 = await put('erase-backup-one', T1); const keep = await put('erase-backup-keep', KEEP); await actor.close()
    const b1 = await createBackup({ dataDir: data, reason: 'pre-hard-erase fixture' }); assert.equal(verifyBackup(b1.backupDir).ok, true, 'offline backup self-contained with target in it'); const b1Name = path.basename(b1.backupDir); const b1db = path.join(b1.backupDir, 'engram.sqlite3'); assert.ok(fs.readFileSync(b1db).includes(Buffer.from(T1)))
    const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: async () => true })
    const req1 = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: t1.memoryId, backupPolicy: 'preserve-and-report' }); assert.equal(req1.backupPolicy, 'preserve-and-report'); await svc.confirm({ ...USER_ERASE, eraseId: req1.eraseId, userId: 'user:alice', scopeHash: req1.scopeHash }); const r1 = await svc.execute({ ...USER_ERASE, eraseId: req1.eraseId, userId: 'user:alice', scopeHash: req1.scopeHash })
    assert.equal(r1.backupPolicy, 'preserve-and-report'); assert.equal(r1.residualBackupCopies.includes(b1Name), true, 'residual verified backup must be explicitly reported'); assert.equal(r1.backupReport.matchedBackupIds.includes(b1Name), true); assert.deepEqual(r1.backupReport.deletedBackupIds, []); assert.equal(r1.mediaLevelSanitisation, false); assert.equal(r1.externalCopies, 'untouched')
    assert.equal(fs.existsSync(b1db), true); assert.ok(fs.readFileSync(b1db).includes(Buffer.from(T1)), 'preserved local backup still contains target raw'); assert.equal(verifyBackup(b1.backupDir).ok, true); assert.equal(fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(T1)), false); assert.equal(fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(KEEP)), true)
    // Second erase uses erase-verified-local on a fresh target/backup; the old preserved backup is unrelated to target two and stays intact.
    const a = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:backup-two', processEpoch: 'mep_erase_b2' }); const n2 = await a.m4.candidates.nominate(nominateArgs('erase-backup-two', T2, 'fact', 'workspace', 'workspace:w')); assert.equal(typeof n2.memoryId, 'string'); await a.close()
    const b2 = await createBackup({ dataDir: data, reason: 'second pre-erase fixture' }); assert.equal(verifyBackup(b2.backupDir).ok, true); const b2Name = path.basename(b2.backupDir); assert.notEqual(b2Name, b1Name); assert.ok(fs.readFileSync(path.join(b2.backupDir, 'engram.sqlite3')).includes(Buffer.from(T2)))
    const req2 = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: n2.memoryId, backupPolicy: 'erase-verified-local' }); await svc.confirm({ ...USER_ERASE, eraseId: req2.eraseId, userId: 'user:alice', scopeHash: req2.scopeHash }); const r2 = await svc.execute({ ...USER_ERASE, eraseId: req2.eraseId, userId: 'user:alice', scopeHash: req2.scopeHash })
    assert.equal(r2.backupReport.deletedBackupIds.includes(b2Name), true, 'report=' + JSON.stringify(r2.backupReport) + ' r2.residual=' + JSON.stringify(r2.residualBackupCopies) + ' b2=' + b2Name + ' exists=' + fs.existsSync(b2.backupDir)); assert.equal(fs.existsSync(b2.backupDir), false, 'selected verified local backup containing target removed'); assert.equal(r2.residualBackupCopies.includes(b2Name), false); assert.equal(r2.mediaLevelSanitisation, false); assert.equal(r2.externalCopies, 'untouched'); assert.ok(r2.limitations && r2.limitations.mediaSanitisation === false)
    assert.equal(fs.existsSync(b1.backupDir), true); assert.equal(verifyBackup(b1.backupDir).ok, true, 'unrelated earlier preserved backup remains valid and independent'); const main = fs.readFileSync(primaryDbPath(data)); assert.equal(main.includes(Buffer.from(T2)), false); assert.equal(main.includes(Buffer.from(KEEP)), true)
    await assert.rejects(() => svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: keep.memoryId, backupPolicy: 'destroy-planet' }), (e) => e.code === HARD_ERASE_CODES.BACKUP_POLICY_INVALID)
    const a2i = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:backup-after', processEpoch: 'mep_erase_b_after' }); a2 = a2i; assert.ok(await a2.m4.read.getMemory(keep.memoryId)); assert.equal(await a2.m4.read.getMemory(n2.memoryId), null)
  } finally { try { await actor.close() } catch {} try { if (a2) await a2.close() } catch {} }
})


function writeChildScript(dir, name, lines) { const file = path.join(dir, name); fs.writeFileSync(file, lines.join('\n') + '\n'); return file }
function runAndKill(child, stage, doneWord) {
  return new Promise((resolve, reject) => {
    let out = '', err = '', killed = false
    const timer = setTimeout(() => { if (!killed) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']) } catch {} ; reject(new Error('child timeout; stdout=' + out + ' stderr=' + err)) } }, 30000)
    child.stdout.on('data', (d) => { out += d.toString(); if (!killed && out.includes(doneWord)) { killed = true; try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']) } catch (e) { reject(e) } } })
    child.stderr.on('data', (d) => { err += d.toString() })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code, signal) => { clearTimeout(timer); if (killed) resolve({ out, err, code, signal }); else reject(new Error('child exited before ready: code=' + code + ' stdout=' + out + ' stderr=' + err)) })
  })
}

test('M4-HARD-ERASE-05 real process kills at three switch-critical stages: old-generation intact before install, new generation intact after install, retry recovers/finalizes the certificate, no half-generation is exposed', async () => {
  const childBase = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-erase-child-')); roots.push(childBase)
  const serviceHref = new URL('../m4/hard-erase-service.js', import.meta.url).href
  const script = writeChildScript(childBase, 'erase-child.mjs', [
    'import { createHardEraseService } from ' + JSON.stringify(serviceHref),
    "const [dataDir, eraseId, userId] = process.argv.slice(2)",
    "const svc = createHardEraseService({ dataDir, verifyUserConfirmation: async () => true, allowTestHooks: true })",
    'try {',
    "  const r = await svc.execute({ actorKind: 'user', userId, eraseId, scopeHash: process.env.ERASE_SCOPE_HASH, confirmation: true })",
    "  process.stdout.write('ERASE_DONE ' + JSON.stringify({ idempotent: r.idempotent, recovered: r.recovered }) + String.fromCharCode(10))",
    '} catch (e) {',
    "  process.stdout.write('ERASE_ERR ' + e.code + ' ' + e.message + String.fromCharCode(10)); process.exitCode = 2",
    '}'
  ])
  for (const stage of ['built-before-checkpoint', 'before-install', 'after-install']) {
    const { data, actor, put } = await fixture()
    const TARGET = 'CRASH-STAGE-' + stage + ' 强杀后目标正文绝不残留或半套。'; const OTHER = 'CRASH-SURVIVOR-' + stage + ' 必须完整幸存。'
    try {
      const tn = await put('erase-crash-' + stage, TARGET); const other = await put('erase-crash-other-' + stage, OTHER); await actor.close()
      const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: async () => true })
      const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: tn.memoryId, backupPolicy: 'preserve-and-report' }); await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash })
      const child = spawn(process.execPath, [script, data, req.eraseId, 'user:alice'], { env: { ...process.env, ERASE_SCOPE_HASH: req.scopeHash, ENGRAM_HARD_ERASE_TEST_HANG: stage }, stdio: ['ignore', 'pipe', 'pipe'] })
      const killed = await runAndKill(child, stage, 'ENGRAM_ERASE_HANG ' + stage); assert.equal(killed.out.includes('ENGRAM_ERASE_HANG ' + stage), true, stage + ' child reached hang hook: ' + killed.out)
      const mainPath = primaryDbPath(data); const journalFile = path.join(data, '.erase', 'journal.json'); const certFile = path.join(data, '.erase', 'certificates', req.eraseId + '.json')
      assert.equal(fs.existsSync(certFile), false, stage + ': killed child must not have finalized certificate'); assert.equal(fs.existsSync(journalFile), true, stage + ': recovery journal retained'); const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'))
      if (stage === 'built-before-checkpoint') {
        assert.equal(journal.phase, 'building'); assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(TARGET)), true, 'old database remains complete before switching'); let oldCheck = openReadOnly(mainPath); try { assert.equal(oldCheck.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.equal(oldCheck.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(tn.memId || tn.memoryId).n, 1) } finally { oldCheck.close() }
        assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(OTHER)), true)
      } else if (stage === 'before-install') {
        assert.equal(journal.phase, 'installing'); assert.equal(shaFile(mainPath), journal.oldMainSha); assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(TARGET)), true, 'old database complete while staging is already prepared'); assert.ok(fs.existsSync(journal.stagingAbs)); assert.equal(shaFile(journal.stagingAbs), journal.newMainSha); assert.equal(fs.readFileSync(journal.stagingAbs).includes(Buffer.from(TARGET)), false); assert.equal(fs.readFileSync(journal.stagingAbs).includes(Buffer.from(OTHER)), true)
      } else {
        assert.equal(journal.phase, 'installing'); assert.equal(shaFile(mainPath), journal.newMainSha); assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(TARGET)), false, 'new database already active after rename'); assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(OTHER)), true); let newCheck = openReadOnly(mainPath); try { assert.equal(newCheck.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.equal(newCheck.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(tn.memoryId).n, 0); assert.ok(newCheck.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(other.memoryId)) } finally { newCheck.close() }
      }
      assert.equal(detectActiveWriter(data).active, false, stage + ': killed child pid is stale, not an active writer'); const beforeRetrySha = shaFile(mainPath)
      const retry = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(retry.ok, true); assert.equal(retry.status, 'scrubbed-active-store'); assert.equal(retry.eraseId, req.eraseId); if (stage === 'built-before-checkpoint') { assert.equal(retry.recovered, false, 'unpublished build is rolled back then retried as a fresh execution'); assert.equal(retry.idempotent, false) } else { assert.equal(retry.recovered, true, stage + ': retry explicitly completes interrupted switch'); assert.equal(retry.idempotent, true) }; assert.equal(fs.existsSync(mainPath + '-wal'), false, stage + ': finalizer removes WAL'); assert.equal(fs.existsSync(mainPath + '-shm'), false, stage + ': finalizer removes SHM'); assert.equal(shaFile(mainPath), retry.newDbSha256); if (stage === 'after-install') assert.equal(retry.newDbSha256, beforeRetrySha, 'after-install recovery finalizes certificate without rebuilding or rewriting DB')
      assert.equal(fs.existsSync(certFile), true); assert.equal(fs.existsSync(journalFile), false); assert.equal(fs.existsSync(path.join(data, '.erase', 'work', req.eraseId)), false)
      const bytes = fs.readFileSync(mainPath); assert.equal(bytes.includes(Buffer.from(TARGET)), false, stage + ': target raw absent from final active generation'); assert.equal(bytes.includes(Buffer.from(OTHER)), true); assert.equal(fs.readFileSync(certFile, 'utf8').includes(TARGET), false)
      const db = openReadOnly(mainPath); try { assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0); verifyAllAudits(db); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(tn.memoryId).n, 0); assert.ok(db.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(other.memoryId)); assert.equal(db.prepare("SELECT COUNT(*) AS n FROM m4_audit_events WHERE action='memory.hard_erase'").get().n, 1) } finally { db.close() }
      const again = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(again.idempotent, true); assert.equal(again.newDbSha256, retry.newDbSha256)
    } finally { try { await actor.close() } catch {} }
  }
})

test('M4-HARD-ERASE-06 real crashed writer leaves committed target bytes in WAL/SHM and a dead writer lock; offline erase recovers safely and final active DB + sidecars contain no target text', async () => {
  const childBase = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-erase-walchild-')); roots.push(childBase)
  const persistHref = new URL('../persistence/index.js', import.meta.url).href
  const TARGET = 'WAL-SECRET-HARD-ERASE-UNIQUE-6f9d 已提交到WAL的原文字节必须清除。'; const OTHER = 'WAL-KEEP-SURVIVOR 其他事实在WAL崩溃恢复后保持完好。'
  const script = writeChildScript(childBase, 'writer-child.mjs', [
    'import { openEngramRuntime } from ' + JSON.stringify(persistHref),
    'const [dataDir, targetId, raw] = process.argv.slice(2)',
    "const actor = await openEngramRuntime({ dataDir, actor: 'm4-erase-wal-test', actorId: 'erase-test:wal-writer', processEpoch: 'mep_erase_wal_writer' })",
    "await actor.m4.audit.append({ actorKind: 'user', actorId: 'user:alice', action: 'fixture.wal.target', targetKind: 'm4_memory', targetId, detail: { leaked: raw }, requestId: 'fixture-wal-leak' })",
    "process.stdout.write('WRITER_READY' + String.fromCharCode(10)); setInterval(() => {}, 1000)"
  ])
  const { data, actor, put } = await fixture(); let after = null
  try {
    const tn = await put('erase-wal-target', TARGET); const other = await put('erase-wal-other', OTHER); await actor.close()
    const child = spawn(process.execPath, [script, data, tn.memoryId, TARGET], { stdio: ['ignore', 'pipe', 'pipe'] }); const killed = await runAndKill(child, 'writer', 'WRITER_READY')
    const mainPath = primaryDbPath(data); assert.ok(fs.existsSync(mainPath + '-wal')); assert.ok(fs.statSync(mainPath + '-wal').size > 0); assert.equal(fs.readFileSync(mainPath + '-wal').includes(Buffer.from(TARGET)), true, 'WAL has committed target bytes after real process kill'); assert.ok(fs.existsSync(mainPath + '-shm'))
    const active = detectActiveWriter(data); assert.equal(active.active, false); assert.equal(active.stale, true, 'writer lock is stale after real kill')
    const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: async () => true }); const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: tn.memoryId, backupPolicy: 'preserve-and-report' }); await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); const res = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash })
    assert.equal(res.ok, true); assert.equal(fs.existsSync(mainPath + '-wal'), false); assert.equal(fs.existsSync(mainPath + '-shm'), false); assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(TARGET)), false); assert.equal(fs.readFileSync(mainPath).includes(Buffer.from(OTHER)), true); assert.equal(fs.existsSync(path.join(data, '.erase', 'work', req.eraseId)), false); assert.equal(detectActiveWriter(data).active, false)
    const db = openReadOnly(mainPath); try { assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); verifyAllAudits(db); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_audit_events WHERE action=\'fixture.wal.target\'').get().n, 0); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(tn.memoryId).n, 0); assert.ok(db.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(other.memoryId)) } finally { db.close() }
    const a = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-test', actorId: 'erase-test:wal-after', processEpoch: 'mep_erase_wal_after' }); after = a; assert.equal(await a.m4.read.getMemory(tn.memoryId), null); assert.ok(await a.m4.read.getMemory(other.memoryId))
  } finally { try { await actor.close() } catch {} try { if (after) await after.close() } catch {} }
})

test('M4-HARD-ERASE-07 transient Windows sharing violations during WAL scrub and rename are retried idempotently; non-transient I/O error fails bounded and remains recoverable', async () => {
  const { data, actor, put } = await fixture(); let a = actor
  const TARGET = 'RETRY-SECRET-HARD-ERASE-7b31 瞬时文件占用不得让擦除卡在半套状态。'; const OTHER = 'RETRY-KEEP-SURVIVOR 7b31 其他事实保持完整。'
  const mainPath = primaryDbPath(data); const origUnlink = fs.unlinkSync; const origRename = fs.renameSync; const origError = console.error;
  try {
    const tn = await put('erase-retry-target', TARGET); const other = await put('erase-retry-other', OTHER); await a.close(); a = null
    const svc = createHardEraseService({ dataDir: data, verifyUserConfirmation: async () => true, testHooks(stage) { if (stage === 'before-install') { fs.writeFileSync(mainPath + '-wal', Buffer.from('simulated-preinstall-wal')); fs.writeFileSync(mainPath + '-shm', Buffer.alloc(64, 7)) } } })
    const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: tn.memoryId, backupPolicy: 'preserve-and-report' }); await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash })
    let walUnlinkCalls = 0; let renameCalls = 0; const logs = []; const unlinkSeen = []
    console.error = (...args) => { logs.push(args.map(String).join(' ')) }
    fs.unlinkSync = function (file) { unlinkSeen.push(String(file)); if (path.resolve(String(file)) === path.resolve(mainPath + '-wal')) { walUnlinkCalls += 1; if (walUnlinkCalls <= 2) { const e = new Error('injected transient sharing violation on WAL'); e.code = 'EPERM'; e.syscall = 'unlink'; throw e } } return origUnlink.call(fs, file) }
    fs.renameSync = function (from, to) { if (to === mainPath && from.includes(path.join('.erase', 'work'))) { renameCalls += 1; if (renameCalls === 1) { const e = new Error('injected transient sharing violation on install'); e.code = 'EBUSY'; e.syscall = 'rename'; throw e } } return origRename.call(fs, from, to) }
    let res; try { res = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }) } finally { fs.unlinkSync = origUnlink; fs.renameSync = origRename; console.error = origError }
    assert.equal(res.ok, true); assert.equal(res.status, 'scrubbed-active-store'); assert.equal(res.idempotent, false); assert.equal(walUnlinkCalls, 3, 'two injected sharing failures then the real unlink'); assert.equal(renameCalls, 2, 'one injected rename sharing failure then the real replace'); assert.equal(logs.filter((l) => l.includes('transient filesystem retry succeeded')).length, 2, 'both WAL scrub and rename recovered'); assert.equal(logs.join(' ').includes(TARGET), false, 'retry diagnostics must not log content')
    assert.equal(fs.existsSync(mainPath + '-wal'), false); assert.equal(fs.existsSync(mainPath + '-shm'), false); assert.equal(shaFile(mainPath), res.newDbSha256); const bytes = fs.readFileSync(mainPath); assert.equal(bytes.includes(Buffer.from(TARGET)), false); assert.equal(bytes.includes(Buffer.from(OTHER)), true); assert.equal(fs.existsSync(path.join(data, '.erase', 'journal.json')), false); assert.equal(fs.existsSync(path.join(data, '.erase', 'certificates', req.eraseId + '.json')), true)
    const db = openReadOnly(mainPath); try { assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0); verifyAllAudits(db); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(tn.memoryId).n, 0); assert.ok(db.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(other.memoryId)) } finally { db.close() }
  } finally { fs.unlinkSync = origUnlink; fs.renameSync = origRename; console.error = origError; try { if (a) await a.close() } catch {} }

  const f = await fixture(); let b = f.actor
  const TARGET2 = 'RETRY-EIO-HARD-ERASE-91fe 非瞬时I/O错误必须明确失败并可恢复。'; const OTHER2 = 'RETRY-EIO-KEEP-91fe 其他事实保持完整。'
  const main2 = primaryDbPath(f.data)
  try {
    const tn = await f.put('erase-eio-target', TARGET2); const other = await f.put('erase-eio-other', OTHER2); await b.close(); b = null
    const svc = createHardEraseService({ dataDir: f.data, verifyUserConfirmation: async () => true })
    const req = await svc.request({ actorKind: 'user', userId: 'user:alice', memoryId: tn.memoryId, backupPolicy: 'preserve-and-report' }); await svc.confirm({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash })
    const shaBefore = shaFile(main2); let eioRenameCalls = 0
    fs.renameSync = function (from, to) { if (to === main2 && from.includes(path.join('.erase', 'work'))) { eioRenameCalls += 1; const e = new Error('injected non-transient I/O failure'); e.code = 'EIO'; e.syscall = 'rename'; throw e } return origRename.call(fs, from, to) }
    let failure = null; try { await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }) } catch (e) { failure = e } finally { fs.renameSync = origRename }
    assert.ok(failure, 'non-transient I/O failure must not be reported as success'); assert.equal(failure.code, 'EIO'); assert.equal(failure.hardEraseStage, 'install-staged-database'); assert.equal(eioRenameCalls, 1, 'must not retry non-transient errors'); assert.equal(fs.existsSync(path.join(f.data, '.erase', 'certificates', req.eraseId + '.json')), false); assert.equal(fs.existsSync(path.join(f.data, '.erase', 'journal.json')), true); assert.equal(shaFile(main2), shaBefore, 'checkpointed old generation remains complete and authoritative before install'); let old = openReadOnly(main2); try { assert.equal(old.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.ok(old.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(tn.memoryId)); assert.ok(old.prepare('SELECT 1 AS p FROM m4_memories WHERE memory_id=?').get(other.memoryId)) } finally { old.close() }
    const recovered = await svc.recover(); assert.equal(recovered.ok, true); assert.equal(recovered.recovered, true); assert.equal(recovered.eraseId, req.eraseId); assert.equal(fs.existsSync(main2 + '-wal'), false); assert.equal(fs.existsSync(main2 + '-shm'), false); assert.equal(fs.existsSync(path.join(f.data, '.erase', 'journal.json')), false); const bytes = fs.readFileSync(main2); assert.equal(bytes.includes(Buffer.from(TARGET2)), false); assert.equal(bytes.includes(Buffer.from(OTHER2)), true); assert.equal(shaFile(main2), recovered.newDbSha256)
    const again = await svc.execute({ ...USER_ERASE, eraseId: req.eraseId, userId: 'user:alice', scopeHash: req.scopeHash }); assert.equal(again.idempotent, true); assert.equal(again.newDbSha256, recovered.newDbSha256)
  } finally { fs.unlinkSync = origUnlink; fs.renameSync = origRename; console.error = origError; try { if (b) await b.close() } catch {} }
})
